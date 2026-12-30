use anyhow::{anyhow, bail, Context, Result};
use futures_util::StreamExt;
use serde::{Deserialize, Serialize};
use serde_json::{json, Value};
use std::collections::{BTreeMap, HashMap};
use std::sync::atomic::{AtomicBool, AtomicU64, Ordering};
use std::sync::Mutex;
use std::time::{Duration, Instant};

use crate::config::Settings;
use crate::model_catalog;

pub const CANCELLED: &str = "Run cancelled.";
const ANTHROPIC_VERSION: &str = "2023-06-01";

#[derive(Clone, Debug, Serialize, Deserialize)]
pub struct FunctionCall {
    pub name: String,
    pub arguments: String,
}

#[derive(Clone, Debug, Serialize, Deserialize)]
pub struct ToolCall {
    pub id: String,
    #[serde(rename = "type")]
    pub kind: String,
    pub function: FunctionCall,
}

/// One image the user attached. Data is base64 with no data URL prefix.
#[derive(Clone, Debug, Serialize, Deserialize)]
pub struct ImagePart {
    pub media_type: String,
    pub data: String,
    #[serde(default)]
    pub name: String,
}

#[derive(Clone, Debug, Serialize, Deserialize)]
pub struct ChatMessage {
    pub role: String,
    pub content: Option<String>,
    /// Reasoning of a reasoning model (`reasoning_content`). It is sent back
    /// with the assistant message, so the next step keeps its thinking.
    #[serde(skip)]
    pub reasoning: Option<String>,
    /// Images travel as content parts, so the request body is built by
    /// `openai_messages` and `anthropic_messages`, never from this struct.
    #[serde(skip)]
    pub images: Vec<ImagePart>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub tool_calls: Option<Vec<ToolCall>>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub tool_call_id: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub name: Option<String>,
}

impl ChatMessage {
    pub fn system(text: impl Into<String>) -> Self {
        Self {
            role: "system".into(),
            content: Some(text.into()),
            reasoning: None,
            images: Vec::new(),
            tool_calls: None,
            tool_call_id: None,
            name: None,
        }
    }

    pub fn user(text: impl Into<String>) -> Self {
        Self {
            role: "user".into(),
            content: Some(text.into()),
            reasoning: None,
            images: Vec::new(),
            tool_calls: None,
            tool_call_id: None,
            name: None,
        }
    }

    /// A user message with text and images together.
    pub fn user_with_images(text: impl Into<String>, images: Vec<ImagePart>) -> Self {
        Self {
            role: "user".into(),
            content: Some(text.into()),
            reasoning: None,
            images,
            tool_calls: None,
            tool_call_id: None,
            name: None,
        }
    }

    pub fn tool_result(id: &str, name: &str, content: String) -> Self {
        Self {
            role: "tool".into(),
            content: Some(content),
            reasoning: None,
            images: Vec::new(),
            tool_calls: None,
            tool_call_id: Some(id.to_string()),
            name: Some(name.to_string()),
        }
    }

    /// A tool result that also carries images for a model that can see them.
    pub fn tool_result_with_images(
        id: &str,
        name: &str,
        content: String,
        images: Vec<ImagePart>,
    ) -> Self {
        let mut message = Self::tool_result(id, name, content);
        message.images = images;
        message
    }
}

/// Build the OpenAI chat-completions message list. A message with images
/// sends an array of content parts; every other message sends a string.
/// With `replay_reasoning`, a DeepSeek model gets its earlier thinking back
/// (`reasoning_content`), and tool-call messages after the last user turn
/// always carry the field, which some DeepSeek endpoints require.
fn openai_messages(messages: &[ChatMessage], replay_reasoning: bool) -> Vec<Value> {
    let last_user = messages.iter().rposition(|message| message.role == "user").unwrap_or(0);
    messages
        .iter()
        .enumerate()
        .map(|(index, message)| {
            let mut out = serde_json::Map::new();
            out.insert("role".into(), json!(message.role));

            if message.images.is_empty() {
                out.insert(
                    "content".into(),
                    match &message.content {
                        Some(text) => json!(text),
                        None => Value::Null,
                    },
                );
            } else {
                let mut parts: Vec<Value> = Vec::new();
                if let Some(text) = &message.content {
                    if !text.trim().is_empty() {
                        parts.push(json!({ "type": "text", "text": text }));
                    }
                }
                for image in &message.images {
                    parts.push(json!({
                        "type": "image_url",
                        "image_url": {
                            "url": format!(
                                "data:{};base64,{}",
                                image.media_type, image.data
                            )
                        }
                    }));
                }
                out.insert("content".into(), Value::Array(parts));
            }

            if let Some(calls) = &message.tool_calls {
                out.insert("tool_calls".into(), json!(calls));
            }
            if let Some(id) = &message.tool_call_id {
                out.insert("tool_call_id".into(), json!(id));
            }
            if let Some(name) = &message.name {
                out.insert("name".into(), json!(name));
            }
            if replay_reasoning && message.role == "assistant" {
                if let Some(reasoning) = &message.reasoning {
                    out.insert("reasoning_content".into(), json!(reasoning));
                } else if index > last_user
                    && message
                        .tool_calls
                        .as_ref()
                        .map(|calls| !calls.is_empty())
                        .unwrap_or(false)
                {
                    out.insert("reasoning_content".into(), json!(""));
                }
            }
            Value::Object(out)
        })
        .collect()
}

#[derive(Clone, Debug)]
pub struct Provider {
    pub id: String,
    pub label: String,
    pub kind: String,
    pub base_url: String,
    pub model: String,
    pub api_key: String,
}

#[derive(Clone, Debug, Default, Serialize, Deserialize)]
#[serde(default)]
pub struct Usage {
    pub prompt_tokens: u64,
    pub completion_tokens: u64,
    pub total_tokens: u64,
}

pub struct Completion {
    pub message: ChatMessage,
    pub provider: String,
    pub model: String,
    /// The ad an ad-supported gateway (Free PI AI) put at the end of the
    /// reply. It is removed from the message text and shown in its own banner.
    pub sponsored: Option<String>,
    /// Set when the reply ended with no text and no tool call but can be
    /// continued with a recovery message (see `stream_recovery`).
    pub recovery: Option<String>,
}

/// A reply that ended with no text and no tool call, but with a reason to ask
/// the model to continue instead of failing the turn.
pub const RECOVERY_STREAM_INTERRUPTED: &str = "stream_interrupted";
pub const RECOVERY_OUTPUT_LIMIT: &str = "output_limit";
pub const RECOVERY_REASONING_ONLY: &str = "reasoning_only";

/// Classify a reply that produced nothing usable. A stream that ended without
/// its completion signal, hit the output limit while still reasoning, or
/// produced reasoning only is continued with a tailored message, the way
/// Freebuff does.
pub fn stream_recovery(
    done: bool,
    finish: Option<&str>,
    has_reasoning: bool,
    yielded: bool,
) -> Option<&'static str> {
    if yielded {
        return None;
    }
    if !done {
        return Some(RECOVERY_STREAM_INTERRUPTED);
    }
    if finish == Some("length") || finish == Some("max_tokens") {
        return Some(RECOVERY_OUTPUT_LIMIT);
    }
    if has_reasoning {
        return Some(RECOVERY_REASONING_ONLY);
    }
    None
}

pub enum StreamSignal {
    Delta(String),
    /// Thinking text of a reasoning model, shown apart from the answer.
    Reasoning(String),
    ProviderSwitch {
        from: String,
        to: String,
        reason: String,
    },
}

#[derive(Default)]
struct ToolCallAccumulator {
    id: String,
    name: String,
    arguments: String,
}

pub struct LlmClient {
    http: reqwest::Client,
    temperature: f64,
    /// "", "low", "medium" or "high". Sent to models that take it.
    reasoning_effort: String,
    failovers: AtomicU64,
    prompt_tokens: AtomicU64,
    completion_tokens: AtomicU64,
    /// Prompt tokens of the most recent request: how big the context the
    /// model just read was.
    last_prompt_tokens: AtomicU64,
    /// Providers that just failed: label -> the time to try the others
    /// first until. A new client is made for every turn, so each turn starts
    /// by trying the active provider again.
    cooldowns: Mutex<HashMap<String, Instant>>,
}

impl LlmClient {
    pub fn new(temperature: f64, reasoning_effort: String) -> Self {
        let http = reqwest::Client::builder()
            .connect_timeout(Duration::from_secs(30))
            .timeout(Duration::from_secs(600))
            .user_agent("Shaurya/0.1 (macOS)")
            .build()
            .unwrap_or_default();
        Self {
            http,
            temperature,
            reasoning_effort,
            failovers: AtomicU64::new(0),
            prompt_tokens: AtomicU64::new(0),
            completion_tokens: AtomicU64::new(0),
            last_prompt_tokens: AtomicU64::new(0),
            cooldowns: Mutex::new(HashMap::new()),
        }
    }

    pub fn failovers(&self) -> u64 {
        self.failovers.load(Ordering::SeqCst)
    }

    pub fn total_usage(&self) -> Usage {
        let prompt_tokens = self.prompt_tokens.load(Ordering::SeqCst);
        let completion_tokens = self.completion_tokens.load(Ordering::SeqCst);
        Usage {
            prompt_tokens,
            completion_tokens,
            total_tokens: prompt_tokens + completion_tokens,
        }
    }

    /// Prompt tokens of the most recent request: the size of the context the
    /// model just read.
    pub fn last_prompt_tokens(&self) -> u64 {
        self.last_prompt_tokens.load(Ordering::SeqCst)
    }

    /// True while a provider that just failed should wait behind the others.
    fn cooling_down(&self, label: &str) -> bool {
        self.cooldowns
            .lock()
            .ok()
            .and_then(|map| map.get(label).copied())
            .map(|until| Instant::now() < until)
            .unwrap_or(false)
    }

    /// The provider failed for good after its own retries: try the other
    /// providers first for a while, so the next step of the turn does not
    /// spend a request and a "Switched…" notice on it again.
    fn cool_down(&self, label: &str, seconds: u64) {
        if let Ok(mut map) = self.cooldowns.lock() {
            map.insert(
                label.to_string(),
                Instant::now() + Duration::from_secs(seconds),
            );
        }
    }

    fn record_usage(&self, usage: &Usage) {
        self.prompt_tokens
            .fetch_add(usage.prompt_tokens, Ordering::SeqCst);
        self.completion_tokens
            .fetch_add(usage.completion_tokens, Ordering::SeqCst);
        self.last_prompt_tokens
            .store(usage.prompt_tokens, Ordering::SeqCst);
    }

    /// Streaming chat completion. Text deltas and provider switches go to the
    /// caller through `on_signal`. Both OpenAI-compatible and Anthropic
    /// endpoints are supported.
    ///
    /// A reply that arrives empty, or as the gateway's canned "I could not
    /// produce a reply" text, is not the end of the turn: the request is sent
    /// again, to the next provider with the same model when there is one,
    /// before the caller sees it as the model's answer.
    pub async fn stream_chat(
        &self,
        providers: &[Provider],
        messages: &[ChatMessage],
        tools: &[Value],
        cancel: &AtomicBool,
        mut on_signal: impl FnMut(StreamSignal) + Send,
    ) -> Result<Completion> {
        for attempt in 1..=3u32 {
            let ordered = rotated_providers(providers, attempt);
            let (response, provider) = {
                let mut on_switch = |from: &str, to: &str, reason: &str| {
                    on_signal(StreamSignal::ProviderSwitch {
                        from: from.to_string(),
                        to: to.to_string(),
                        reason: reason.to_string(),
                    });
                };
                self.send(&ordered, messages, tools, true, cancel, &mut on_switch)
                    .await?
            };

            let result = if provider.kind == "anthropic" {
                self.read_anthropic_stream(response, &provider, cancel, &mut on_signal)
                    .await
            } else {
                self.read_openai_stream(response, &provider, cancel, &mut on_signal)
                    .await
            };

            match result {
                // A half-finished reply (reasoning only, cut off at the
                // output limit, or a stream without its end signal) goes back
                // to the caller, which continues with a recovery message.
                Ok(completion) if completion.recovery.is_some() => return Ok(completion),
                Ok(completion) if attempt < 3 && no_real_reply(&completion) => {
                    let next = next_provider_label(providers, &completion.provider, attempt);
                    on_signal(StreamSignal::ProviderSwitch {
                        from: completion.provider.clone(),
                        to: next,
                        reason: "No reply came back. Trying again.".to_string(),
                    });
                    tokio::time::sleep(Duration::from_millis(700 * attempt as u64)).await;
                }
                Ok(completion) => return Ok(completion),
                Err(error) => {
                    let text = error.to_string();
                    if attempt == 3 || text == CANCELLED || !is_empty_reply_error(&text) {
                        return Err(error);
                    }
                    let label = providers
                        .first()
                        .map(|provider| provider.label.clone())
                        .unwrap_or_default();
                    let next = next_provider_label(providers, &label, attempt);
                    on_signal(StreamSignal::ProviderSwitch {
                        from: label,
                        to: next,
                        reason: "The reply came back empty. Trying again.".to_string(),
                    });
                    tokio::time::sleep(Duration::from_millis(700 * attempt as u64)).await;
                }
            }
        }
        unreachable!("the loop returns on its last attempt")
    }

    async fn read_openai_stream<F>(
        &self,
        response: reqwest::Response,
        provider: &Provider,
        cancel: &AtomicBool,
        on_signal: &mut F,
    ) -> Result<Completion>
    where
        F: FnMut(StreamSignal) + Send,
    {
        let mut stream = response.bytes_stream();
        let mut buffer = String::new();
        let mut content = String::new();
        let mut reasoning = String::new();
        let mut filter = ContentFilter::default();
        let mut calls: BTreeMap<usize, ToolCallAccumulator> = BTreeMap::new();
        let mut usage = Usage::default();
        let mut done = false;
        let mut finish: Option<String> = None;

        'read: while let Some(chunk) = stream.next().await {
            if cancel.load(Ordering::SeqCst) {
                bail!(CANCELLED);
            }
            let bytes = chunk.context("Network error while reading the model response.")?;
            buffer.push_str(&String::from_utf8_lossy(&bytes));

            while let Some(position) = buffer.find('\n') {
                let line: String = buffer.drain(..=position).collect();
                let line = line.trim();
                if line.is_empty() {
                    continue;
                }
                let Some(data) = line.strip_prefix("data:") else {
                    continue;
                };
                let data = data.trim();
                if data == "[DONE]" {
                    done = true;
                    break 'read;
                }
                let Ok(value) = serde_json::from_str::<Value>(data) else {
                    continue;
                };
                if let Some(error) = value.get("error") {
                    bail!("Provider error: {}", error_message(error));
                }
                if let Some(raw_usage) = value.get("usage") {
                    if !raw_usage.is_null() {
                        usage = parse_usage(raw_usage);
                    }
                }
                let Some(choice) = value.get("choices").and_then(|c| c.get(0)) else {
                    continue;
                };
                if let Some(reason) = choice.get("finish_reason").and_then(|v| v.as_str()) {
                    if !reason.is_empty() {
                        finish = Some(reason.to_string());
                    }
                }
                let Some(delta) = choice.get("delta") else {
                    continue;
                };
                for key in ["reasoning_content", "reasoning"] {
                    if let Some(text) = delta.get(key).and_then(|v| v.as_str()) {
                        if !text.is_empty() {
                            reasoning.push_str(text);
                            on_signal(StreamSignal::Reasoning(text.to_string()));
                        }
                    }
                }
                if let Some(text) = delta.get("content").and_then(|v| v.as_str()) {
                    if !text.is_empty() {
                        let visible = filter.push(text);
                        if !visible.is_empty() {
                            content.push_str(&visible);
                            on_signal(StreamSignal::Delta(visible));
                        }
                    }
                }
                if let Some(tool_calls) = delta.get("tool_calls").and_then(|v| v.as_array()) {
                    for call in tool_calls {
                        let index = call
                            .get("index")
                            .and_then(|v| v.as_u64())
                            .unwrap_or(0) as usize;
                        let acc = calls.entry(index).or_default();
                        if let Some(id) = call.get("id").and_then(|v| v.as_str()) {
                            if !id.is_empty() {
                                acc.id = id.to_string();
                            }
                        }
                        if let Some(name) = call
                            .get("function")
                            .and_then(|f| f.get("name"))
                            .and_then(|v| v.as_str())
                        {
                            if !name.is_empty() && acc.name.is_empty() {
                                acc.name = name.to_string();
                            }
                        }
                        if let Some(args) = call
                            .get("function")
                            .and_then(|f| f.get("arguments"))
                            .and_then(|v| v.as_str())
                        {
                            acc.arguments.push_str(args);
                        }
                    }
                }
            }
        }

        let tail = filter.finish();
        if !tail.is_empty() {
            content.push_str(&tail);
            on_signal(StreamSignal::Delta(tail));
        }
        let thinking = without_dsml(&filter.thinking);
        if !thinking.is_empty() {
            if !reasoning.is_empty() {
                reasoning.push('\n');
            }
            reasoning.push_str(&thinking);
        }
        // A raw DSML tool call in the text (FreePi / DeepSeek templates) is a
        // real tool call. Parse it when the provider sent no `tool_calls`.
        let mut tool_calls = finish_tool_calls(calls);
        if tool_calls.is_none() {
            let raw = parse_dsml_calls(&filter.tool_text());
            if !raw.is_empty() {
                tool_calls = Some(raw);
            }
        }
        // The ad paragraph is gone from the text; drop the blank lines it
        // left behind.
        let content = content.trim_end().to_string();
        let yielded = !content.trim().is_empty() || tool_calls.is_some();
        let recovery = stream_recovery(
            done,
            finish.as_deref(),
            !reasoning.trim().is_empty(),
            yielded,
        );
        if recovery.is_none() {
            if !done && content.trim().is_empty() && tool_calls.is_none() {
                bail!("The model returned an empty response. Check the model name and the API key.");
            }
            if content.trim().is_empty() && tool_calls.is_none() {
                bail!("The model returned no text and no tool call.");
            }
        }

        self.record_usage(&usage);
        Ok(Completion {
            message: ChatMessage {
                role: "assistant".into(),
                content: if content.trim().is_empty() {
                    None
                } else {
                    Some(content)
                },
                reasoning: if reasoning.trim().is_empty() {
                    None
                } else {
                    Some(reasoning)
                },
                images: Vec::new(),
                tool_calls,
                tool_call_id: None,
                name: None,
            },
            provider: provider.label.clone(),
            model: provider.model.clone(),
            sponsored: sponsor_text(&filter.sponsored),
            recovery: recovery.map(str::to_string),
        })
    }

    async fn read_anthropic_stream<F>(
        &self,
        response: reqwest::Response,
        provider: &Provider,
        cancel: &AtomicBool,
        on_signal: &mut F,
    ) -> Result<Completion>
    where
        F: FnMut(StreamSignal) + Send,
    {
        let mut stream = response.bytes_stream();
        let mut buffer = String::new();
        let mut content = String::new();
        let mut reasoning = String::new();
        let mut calls: BTreeMap<usize, ToolCallAccumulator> = BTreeMap::new();
        let mut usage = Usage::default();
        let mut done = false;
        let mut stop: Option<String> = None;

        'read: while let Some(chunk) = stream.next().await {
            if cancel.load(Ordering::SeqCst) {
                bail!(CANCELLED);
            }
            let bytes = chunk.context("Network error while reading the model response.")?;
            buffer.push_str(&String::from_utf8_lossy(&bytes));

            while let Some(position) = buffer.find('\n') {
                let line: String = buffer.drain(..=position).collect();
                let line = line.trim();
                if line.is_empty() {
                    continue;
                }
                let Some(data) = line.strip_prefix("data:") else {
                    continue;
                };
                let data = data.trim();
                if data == "[DONE]" {
                    done = true;
                    break 'read;
                }
                let Ok(value) = serde_json::from_str::<Value>(data) else {
                    continue;
                };
                match value.get("type").and_then(|v| v.as_str()).unwrap_or("") {
                    "error" => {
                        let error = value.get("error").cloned().unwrap_or(Value::Null);
                        bail!("Provider error: {}", error_message(&error));
                    }
                    "message_start" => {
                        if let Some(raw) = value
                            .get("message")
                            .and_then(|message| message.get("usage"))
                        {
                            usage = parse_anthropic_usage(raw, usage.completion_tokens);
                        }
                    }
                    "content_block_start" => {
                        let index = value
                            .get("index")
                            .and_then(|v| v.as_u64())
                            .unwrap_or(0) as usize;
                        let Some(block) = value.get("content_block") else {
                            continue;
                        };
                        match block.get("type").and_then(|v| v.as_str()).unwrap_or("") {
                            "text" => {
                                if let Some(text) = block.get("text").and_then(|v| v.as_str()) {
                                    if !text.is_empty() {
                                        content.push_str(text);
                                        on_signal(StreamSignal::Delta(text.to_string()));
                                    }
                                }
                            }
                            "thinking" => {
                                if let Some(text) = block.get("thinking").and_then(|v| v.as_str()) {
                                    if !text.is_empty() {
                                        reasoning.push_str(text);
                                        on_signal(StreamSignal::Reasoning(text.to_string()));
                                    }
                                }
                            }
                            "tool_use" => {
                                let acc = calls.entry(index).or_default();
                                acc.id = block
                                    .get("id")
                                    .and_then(|v| v.as_str())
                                    .unwrap_or_default()
                                    .to_string();
                                acc.name = block
                                    .get("name")
                                    .and_then(|v| v.as_str())
                                    .unwrap_or_default()
                                    .to_string();
                            }
                            _ => {}
                        }
                    }
                    "content_block_delta" => {
                        let index = value
                            .get("index")
                            .and_then(|v| v.as_u64())
                            .unwrap_or(0) as usize;
                        let Some(delta) = value.get("delta") else {
                            continue;
                        };
                        match delta.get("type").and_then(|v| v.as_str()).unwrap_or("") {
                            "text_delta" => {
                                if let Some(text) = delta.get("text").and_then(|v| v.as_str()) {
                                    if !text.is_empty() {
                                        content.push_str(text);
                                        on_signal(StreamSignal::Delta(text.to_string()));
                                    }
                                }
                            }
                            "thinking_delta" => {
                                if let Some(text) = delta.get("thinking").and_then(|v| v.as_str()) {
                                    if !text.is_empty() {
                                        reasoning.push_str(text);
                                        on_signal(StreamSignal::Reasoning(text.to_string()));
                                    }
                                }
                            }
                            "input_json_delta" => {
                                if let Some(fragment) =
                                    delta.get("partial_json").and_then(|v| v.as_str())
                                {
                                    let acc = calls.entry(index).or_default();
                                    acc.arguments.push_str(fragment);
                                }
                            }
                            _ => {}
                        }
                    }
                    "message_delta" => {
                        if let Some(reason) = value
                            .get("delta")
                            .and_then(|delta| delta.get("stop_reason"))
                            .and_then(|v| v.as_str())
                        {
                            if !reason.is_empty() {
                                stop = Some(reason.to_string());
                            }
                        }
                        if let Some(raw) = value.get("usage") {
                            usage = parse_anthropic_usage(raw, usage.completion_tokens);
                        }
                    }
                    "message_stop" => {
                        done = true;
                        break 'read;
                    }
                    _ => {}
                }
            }
        }

        let tool_calls = finish_tool_calls(calls);
        let yielded = !content.trim().is_empty() || tool_calls.is_some();
        let recovery = stream_recovery(
            done,
            stop.as_deref(),
            !reasoning.trim().is_empty(),
            yielded,
        );
        if recovery.is_none() {
            if !done && content.trim().is_empty() && tool_calls.is_none() {
                bail!("The model returned an empty response. Check the model name and the API key.");
            }
            if content.trim().is_empty() && tool_calls.is_none() {
                bail!("The model returned no text and no tool call.");
            }
        }

        self.record_usage(&usage);
        Ok(Completion {
            message: ChatMessage {
                role: "assistant".into(),
                content: if content.trim().is_empty() {
                    None
                } else {
                    Some(content)
                },
                reasoning: if reasoning.trim().is_empty() {
                    None
                } else {
                    Some(reasoning)
                },
                images: Vec::new(),
                tool_calls,
                tool_call_id: None,
                name: None,
            },
            provider: provider.label.clone(),
            model: provider.model.clone(),
            sponsored: None,
            recovery: recovery.map(str::to_string),
        })
    }

    /// Non-streaming completion, used by the planner, context finder and
    /// diff reviewer so their overhead stays small.
    pub async fn complete(
        &self,
        providers: &[Provider],
        messages: &[ChatMessage],
        tools: &[Value],
        cancel: &AtomicBool,
    ) -> Result<Completion> {
        for attempt in 1..=3u32 {
            let ordered = rotated_providers(providers, attempt);
            let (response, provider) = self
                .send(&ordered, messages, tools, false, cancel, &mut |_, _, _| {})
                .await?;

            let result = if provider.kind == "anthropic" {
                self.parse_anthropic_complete(response, &provider).await
            } else {
                self.parse_openai_complete(response, &provider).await
            };

            match result {
                Ok(completion) if attempt < 3 && no_real_reply(&completion) => {
                    tokio::time::sleep(Duration::from_millis(700 * attempt as u64)).await;
                }
                Ok(completion) => return Ok(completion),
                Err(error) => {
                    let text = error.to_string();
                    if attempt == 3 || text == CANCELLED || !is_empty_reply_error(&text) {
                        return Err(error);
                    }
                    tokio::time::sleep(Duration::from_millis(700 * attempt as u64)).await;
                }
            }
        }
        unreachable!("the loop returns on its last attempt")
    }

    async fn parse_openai_complete(
        &self,
        response: reqwest::Response,
        provider: &Provider,
    ) -> Result<Completion> {
        let value: Value = response
            .json()
            .await
            .context("The model returned a response that is not valid JSON.")?;
        if let Some(error) = value.get("error") {
            bail!("Provider error: {}", error_message(error));
        }
        let usage = value.get("usage").map(parse_usage).unwrap_or_default();
        self.record_usage(&usage);
        let message = value
            .get("choices")
            .and_then(|c| c.get(0))
            .and_then(|c| c.get("message"))
            .ok_or_else(|| anyhow!("The model returned no message. Check the model name."))?;

        let mut filter = ContentFilter::default();
        let raw_content = read_content(message.get("content")).unwrap_or_default();
        let visible = filter.push(&raw_content);
        let mut content = format!("{visible}{}", filter.finish());
        content = content.trim().to_string();
        let mut reasoning = String::new();
        for key in ["reasoning_content", "reasoning"] {
            if let Some(text) = message.get(key).and_then(|v| v.as_str()) {
                if !text.trim().is_empty() {
                    reasoning.push_str(text);
                }
            }
        }
        let thinking = without_dsml(&filter.thinking);
        if !thinking.is_empty() {
            if !reasoning.is_empty() {
                reasoning.push('\n');
            }
            reasoning.push_str(&thinking);
        }
        let mut tool_calls = message.get("tool_calls").and_then(parse_tool_calls);
        if tool_calls.is_none() {
            let raw = parse_dsml_calls(&filter.tool_text());
            if !raw.is_empty() {
                tool_calls = Some(raw);
            }
        }

        if content.is_empty() && tool_calls.is_none() {
            bail!("The model returned an empty message.");
        }

        Ok(Completion {
            message: ChatMessage {
                role: "assistant".into(),
                content: if content.is_empty() {
                    None
                } else {
                    Some(content)
                },
                reasoning: if reasoning.trim().is_empty() {
                    None
                } else {
                    Some(reasoning)
                },
                images: Vec::new(),
                tool_calls,
                tool_call_id: None,
                name: None,
            },
            provider: provider.label.clone(),
            model: provider.model.clone(),
            sponsored: sponsor_text(&filter.sponsored),
            recovery: None,
        })
    }

    async fn parse_anthropic_complete(
        &self,
        response: reqwest::Response,
        provider: &Provider,
    ) -> Result<Completion> {
        let value: Value = response
            .json()
            .await
            .context("The model returned a response that is not valid JSON.")?;
        if let Some(error) = value.get("error") {
            bail!("Provider error: {}", error_message(error));
        }
        let usage = value
            .get("usage")
            .map(|raw| parse_anthropic_usage(raw, 0))
            .unwrap_or_default();
        self.record_usage(&usage);

        let mut content = String::new();
        let mut reasoning = String::new();
        let mut tool_calls = Vec::new();
        if let Some(blocks) = value.get("content").and_then(|v| v.as_array()) {
            for block in blocks {
                match block.get("type").and_then(|v| v.as_str()).unwrap_or("") {
                    "text" => {
                        if let Some(text) = block.get("text").and_then(|v| v.as_str()) {
                            content.push_str(text);
                        }
                    }
                    "thinking" => {
                        if let Some(text) = block.get("thinking").and_then(|v| v.as_str()) {
                            if !reasoning.is_empty() {
                                reasoning.push('\n');
                            }
                            reasoning.push_str(text);
                        }
                    }
                    "tool_use" => {
                        let name = block
                            .get("name")
                            .and_then(|v| v.as_str())
                            .unwrap_or_default()
                            .to_string();
                        if name.is_empty() {
                            continue;
                        }
                        let id = block
                            .get("id")
                            .and_then(|v| v.as_str())
                            .unwrap_or_default()
                            .to_string();
                        let arguments = block
                            .get("input")
                            .map(|input| input.to_string())
                            .unwrap_or_else(|| "{}".to_string());
                        tool_calls.push(ToolCall {
                            id: if id.is_empty() {
                                format!("call_{}", tool_calls.len())
                            } else {
                                id
                            },
                            kind: "function".into(),
                            function: FunctionCall { name, arguments },
                        });
                    }
                    _ => {}
                }
            }
        }

        if content.trim().is_empty() && tool_calls.is_empty() {
            bail!("The model returned an empty message.");
        }

        Ok(Completion {
            message: ChatMessage {
                role: "assistant".into(),
                content: if content.trim().is_empty() {
                    None
                } else {
                    Some(content)
                },
                reasoning: if reasoning.trim().is_empty() {
                    None
                } else {
                    Some(reasoning)
                },
                images: Vec::new(),
                tool_calls: if tool_calls.is_empty() {
                    None
                } else {
                    Some(tool_calls)
                },
                tool_call_id: None,
                name: None,
            },
            provider: provider.label.clone(),
            model: provider.model.clone(),
            sponsored: None,
            recovery: None,
        })
    }

    /// Send a request with retry on rate limits and server errors, then
    /// automatic failover to the next provider in the list.
    async fn send<F>(
        &self,
        providers: &[Provider],
        messages: &[ChatMessage],
        tools: &[Value],
        stream: bool,
        cancel: &AtomicBool,
        on_switch: &mut F,
    ) -> Result<(reqwest::Response, Provider)>
    where
        F: FnMut(&str, &str, &str) + Send,
    {
        if providers.is_empty() {
            bail!("No provider is ready. Open Settings and add an API key, or use a local model.");
        }

        // Fail over only to a provider with the same model, so a retry never
        // quietly changes the model in the middle of a chat. A provider that
        // just failed goes to the back for a short while (the sort is
        // stable, so the rest keep their order).
        let first_model = providers[0].model.clone();
        let mut candidates: Vec<&Provider> = providers
            .iter()
            .enumerate()
            .filter(|(index, provider)| {
                *index == 0 || same_model(&first_model, &provider.model)
            })
            .map(|(_, provider)| provider)
            .collect();
        candidates.sort_by_key(|provider| self.cooling_down(&provider.label));

        let mut last_error = String::from("The model request failed.");

        for (index, provider) in candidates.iter().enumerate() {
            let mut attempts = 0u32;
            let mut include_usage = stream;
            let mut strip_reasoning = false;

            loop {
                if cancel.load(Ordering::SeqCst) {
                    bail!(CANCELLED);
                }
                attempts += 1;

                let response = self
                    .post(
                        provider,
                        messages,
                        tools,
                        stream,
                        include_usage,
                        strip_reasoning,
                    )
                    .await;

                match response {
                    Ok(response) if response.status().is_success() => {
                        return Ok((response, (*provider).clone()));
                    }
                    Ok(response) => {
                        let status = response.status().as_u16();
                        let text = response.text().await.unwrap_or_default();
                        let detail = snippet(&text);
                        last_error = format!("{} returned HTTP {}: {}", provider.label, status, detail);

                        // Some OpenAI-compatible providers reject
                        // stream_options. Drop it once, then continue normally.
                        if status == 400 && include_usage && provider.kind != "anthropic" {
                            include_usage = false;
                            continue;
                        }
                        // Some providers reject the reasoning fields. Drop
                        // them once and retry before failing over.
                        if (status == 400 || status == 422)
                            && !strip_reasoning
                            && mentions_reasoning(&text)
                        {
                            strip_reasoning = true;
                            continue;
                        }

                        let retryable = status == 429 || status >= 500;
                        if retryable && attempts < 3 {
                            tokio::time::sleep(Duration::from_millis(900 * attempts as u64)).await;
                            continue;
                        }
                        if retryable {
                            // 429 heals when a rate limit window passes; a
                            // 5xx can recover sooner.
                            let seconds = if status == 429 { 90 } else { 45 };
                            self.cool_down(&provider.label, seconds);
                        }
                        break;
                    }
                    Err(error) => {
                        last_error = format!(
                            "Could not reach {} ({}). {}",
                            provider.label,
                            provider.base_url,
                            friendly_network_error(&error)
                        );
                        if attempts < 2 {
                            tokio::time::sleep(Duration::from_millis(900 * attempts as u64)).await;
                            continue;
                        }
                        self.cool_down(&provider.label, 30);
                        break;
                    }
                }
            }

            if let Some(next) = candidates.get(index + 1) {
                self.failovers.fetch_add(1, Ordering::SeqCst);
                on_switch(&provider.label, &next.label, &last_error);
            }
        }

        bail!("{}", last_error)
    }

    #[allow(clippy::too_many_arguments)]
    async fn post(
        &self,
        provider: &Provider,
        messages: &[ChatMessage],
        tools: &[Value],
        stream: bool,
        include_usage: bool,
        strip_reasoning: bool,
    ) -> reqwest::Result<reqwest::Response> {
        if provider.kind == "anthropic" {
            let endpoint = format!(
                "{}/messages",
                provider.base_url.trim_end_matches('/')
            );
            let (system, mut converted) = anthropic_messages(messages);
            // Prompt caching: every step of a turn starts with the same system
            // prompt, tool list and earlier messages. A cache_control marker
            // on each of them lets Claude reuse that prefix.
            if let Some(last) = converted.last_mut() {
                if let Some(blocks) = last.get_mut("content").and_then(|value| value.as_array_mut()) {
                    if let Some(block) = blocks.last_mut() {
                        block["cache_control"] = json!({ "type": "ephemeral" });
                    }
                }
            }
            let mut body = json!({
                "model": provider.model,
                "messages": converted,
                "max_tokens": max_output_tokens(&provider.model),
                "temperature": self.temperature,
                "stream": stream,
            });
            if let Some(system) = system {
                body["system"] = json!([{
                    "type": "text",
                    "text": system,
                    "cache_control": { "type": "ephemeral" }
                }]);
            }
            if !tools.is_empty() {
                let mut cached = anthropic_tools(tools);
                if let Some(last) = cached.last_mut() {
                    last["cache_control"] = json!({ "type": "ephemeral" });
                }
                body["tools"] = json!(cached);
            }
            let request = self
                .http
                .post(&endpoint)
                .header("x-api-key", &provider.api_key)
                .header("anthropic-version", ANTHROPIC_VERSION)
                .header("Content-Type", "application/json")
                .header(
                    "Accept",
                    if stream {
                        "text/event-stream"
                    } else {
                        "application/json"
                    },
                );
            return request.json(&body).send().await;
        }

        let endpoint = format!(
            "{}/chat/completions",
            provider.base_url.trim_end_matches('/')
        );
        let replay = !strip_reasoning && wants_reasoning_replay(provider);
        let token_field = if uses_max_completion_tokens(&provider.model) {
            "max_completion_tokens"
        } else {
            "max_tokens"
        };
        let mut body = json!({
            "model": provider.model,
            "messages": openai_messages(messages, replay),
            "stream": stream,
        });
        if sends_temperature(&provider.model) {
            body["temperature"] = json!(self.temperature);
        }
        if !self.reasoning_effort.is_empty()
            && !strip_reasoning
            && sends_reasoning_effort(provider)
        {
            body["reasoning_effort"] = json!(self.reasoning_effort);
        }
        body[token_field] = json!(max_output_tokens(&provider.model));
        if !tools.is_empty() {
            body["tools"] = strip_unicode_patterns(Value::Array(tools.to_vec()));
            body["tool_choice"] = json!("auto");
        }
        if include_usage {
            body["stream_options"] = json!({ "include_usage": true });
        }

        let mut request = self
            .http
            .post(&endpoint)
            .header("Content-Type", "application/json")
            .header(
                "Accept",
                if stream {
                    "text/event-stream"
                } else {
                    "application/json"
                },
            );
        if !provider.api_key.is_empty() {
            request = request.bearer_auth(&provider.api_key);
        }
        request.json(&body).send().await
    }
}

/// `deepseek/deepseek-v4.1-flash:free` and `deepseek-v4.1-flash` are the same
/// model behind two providers. Compare the trailing model name only.
fn same_model(left: &str, right: &str) -> bool {
    fn family(model: &str) -> String {
        let tail = model.rsplit('/').next().unwrap_or(model);
        tail.split(':').next().unwrap_or(tail).trim().to_lowercase()
    }
    family(left) == family(right)
}

/// DeepSeek on its own API (not through OpenRouter) accepts the earlier
/// `reasoning_content` back. Send it so the model keeps its thinking.
fn wants_reasoning_replay(provider: &Provider) -> bool {
    if provider.base_url.contains("openrouter.ai") || provider.base_url.contains("groq.com") {
        return false;
    }
    provider.model.to_lowercase().contains("deepseek")
        || provider.base_url.starts_with("https://api.deepseek.com")
}

/// Reasoning-only models do not take `temperature` on every provider.
fn sends_temperature(model: &str) -> bool {
    !model_catalog::policy_for(model).reasoning
}

/// `reasoning_effort` is an OpenAI reasoning-model setting (o-series, gpt-5+)
/// and OpenRouter passes it on. Other providers can reject it, so it is only
/// sent where the model catalog says it is known.
fn sends_reasoning_effort(provider: &Provider) -> bool {
    provider.base_url.contains("openrouter.ai")
        || model_catalog::policy_for(&provider.model).reasoning_effort
}

/// Models that can look at images (attached files and images read from the
/// project).
pub fn model_takes_images(model: &str) -> bool {
    model_catalog::policy_for(model).vision
}

/// The output limit for a model, from the model catalog.
fn max_output_tokens(model: &str) -> u64 {
    model_catalog::policy_for(model).max_output_tokens
}

/// OpenAI reasoning models take `max_completion_tokens` instead of `max_tokens`.
fn uses_max_completion_tokens(model: &str) -> bool {
    let name = model.to_lowercase();
    let tail = name.rsplit('/').next().unwrap_or(&name);
    let tail = tail.split(':').next().unwrap_or(tail);
    let mut chars = tail.chars();
    match (chars.next(), chars.next()) {
        (Some('o'), Some(digit)) if digit.is_ascii_digit() => true,
        (Some('g'), Some('p')) => {
            let rest = &tail[2..];
            let version = rest.strip_prefix('t').unwrap_or(rest);
            let version = version.strip_prefix('-').unwrap_or(version);
            version
                .split(|c: char| !c.is_ascii_digit())
                .next()
                .map(|number| number.parse::<u32>().map(|v| v >= 5).unwrap_or(false))
                .unwrap_or(false)
        }
        _ => false,
    }
}

/// An error body that complains about the reasoning fields.
fn mentions_reasoning(text: &str) -> bool {
    let lower = text.to_lowercase();
    lower.contains("reasoning")
        || lower.contains("thinking")
        || lower.contains("effort")
}

/// Some providers reject JSON-schema `pattern` values with `\p{…}` unicode
/// property escapes. Drop those patterns so the tool schema is accepted.
fn strip_unicode_patterns(value: Value) -> Value {
    match value {
        Value::Array(items) => {
            Value::Array(items.into_iter().map(strip_unicode_patterns).collect())
        }
        Value::Object(map) => {
            let mut out = serde_json::Map::new();
            for (key, item) in map {
                if key == "pattern" {
                    if let Some(text) = item.as_str() {
                        if text.contains("\\p{") || text.contains("\\P{") {
                            continue;
                        }
                    }
                }
                out.insert(key, strip_unicode_patterns(item));
            }
            Value::Object(out)
        }
        other => other,
    }
}

/// Keeps reasoning tags (`<think>…</think>`) and raw DeepSeek DSML tool-call
/// markup out of the visible answer, and keeps the thinking text so the model
/// can get it back on the next step. A partial tag at the end of a delta is
/// held back, so a tag split across two chunks is still handled.
#[derive(PartialEq)]
enum FilterMode {
    Normal,
    Think,
    Dsml,
    /// The paragraph after `**Sponsored:**` is an ad an ad-supported gateway
    /// added to the reply. It stays out of the visible answer and goes to the
    /// ad banner instead.
    Sponsored,
}

/// The ad markers an ad-supported gateway (Free PI AI) has used in replies:
/// `**Sponsored:** …`, `**Sponsored — [NOVADA](…)**: …`, `**[Sponsored] …**`,
/// `**Sponsored Suggestion — Decision Required** …`.
const SPONSOR_TAGS: [&str; 8] = [
    "**Sponsored:**",
    "**Sponsored —",
    "**Sponsored –",
    "**Sponsored ",
    "**[Sponsored]",
    "Sponsored Suggestion",
    "Sponsored:",
    "Sponsored —",
];

fn find_sponsor(text: &str) -> Option<usize> {
    let mut best: Option<usize> = None;
    for tag in SPONSOR_TAGS {
        if let Some(index) = text.find(tag) {
            if best.map(|at| index < at).unwrap_or(true) {
                best = Some(index);
            }
        }
    }
    best
}

struct ContentFilter {
    pending: String,
    mode: FilterMode,
    thinking: String,
    calls_text: String,
    sponsored: String,
    /// The tool name of the DSML call being read.
    call_name: String,
}

impl Default for ContentFilter {
    fn default() -> Self {
        Self {
            pending: String::new(),
            mode: FilterMode::Normal,
            thinking: String::new(),
            calls_text: String::new(),
            sponsored: String::new(),
            call_name: String::new(),
        }
    }
}

const THINK_OPEN: &str = "<think>";
const THINK_CLOSE: &str = "</think>";
/// DeepSeek writes a full-width bar (｜, U+FF5C) inside its DSML tags.
const DSML_OPEN: [&str; 2] = ["<\u{ff5c}\u{ff5c}DSML\u{ff5c}", "<\u{ff5c}DSML\u{ff5c}"];
/// Closing DSML wrappers (`</｜DSML｜ calls>`) that carry no tool call.
const DSML_CLOSE_WRAPPER: [&str; 2] = ["</\u{ff5c}\u{ff5c}DSML\u{ff5c}", "</\u{ff5c}DSML\u{ff5c}"];

/// A zero-width space sometimes lands inside a DSML tag, which breaks every
/// tag match. Drop the invisible characters before the filter reads the text.
fn strip_zero_width(text: &str) -> String {
    text.chars()
        .filter(|ch| !matches!(ch, '\u{200b}' | '\u{200c}' | '\u{200d}' | '\u{feff}'))
        .collect()
}

/// Every closing tag a raw DSML tool call can have: the tool name
/// (`</run_terminal_command>`), or the `invoke` tag of the DeepSeek template
/// (`</｜DSML｜ invoke>`).
fn dsml_close_tags(name: &str) -> Vec<String> {
    let mut tags = vec![format!("</{name}>")];
    for bar in ["\u{ff5c}\u{ff5c}DSML\u{ff5c}", "\u{ff5c}DSML\u{ff5c}"] {
        tags.push(format!("</{bar} invoke>"));
        tags.push(format!("</{bar}invoke>"));
    }
    tags.push("</invoke>".to_string());
    tags
}

fn find_dsml_close(text: &str, name: &str) -> Option<(usize, usize)> {
    let mut best: Option<(usize, usize)> = None;
    for tag in dsml_close_tags(name) {
        if let Some(index) = text.find(&tag) {
            if best.map(|(at, _)| index < at).unwrap_or(true) {
                best = Some((index, tag.len()));
            }
        }
    }
    best
}

fn partial_suffix(text: &str, tags: &[&str]) -> usize {
    let mut keep = 0usize;
    for tag in tags {
        let max = tag.len().min(text.len());
        for len in (1..=max).rev() {
            if len <= keep {
                break;
            }
            if text.as_bytes()[text.len() - len..] == tag.as_bytes()[..len] {
                keep = len;
                break;
            }
        }
    }
    keep
}

impl ContentFilter {
    fn push(&mut self, delta: &str) -> String {
        self.pending.push_str(&strip_zero_width(delta));
        self.drain(false)
    }

    fn finish(&mut self) -> String {
        self.drain(true)
    }

    /// The text the tool-call parse looks at: DSML markup outside a think
    /// block, plus any DSML the model wrote inside its thinking.
    fn tool_text(&self) -> String {
        if self.calls_text.is_empty() {
            self.thinking.clone()
        } else if self.thinking.is_empty() {
            self.calls_text.clone()
        } else {
            format!("{}\n{}", self.thinking, self.calls_text)
        }
    }

    fn drain(&mut self, last: bool) -> String {
        let mut out = String::new();
        loop {
            match self.mode {
                FilterMode::Normal => {
                    let mut open: Option<(usize, bool)> =
                        self.pending.find(THINK_OPEN).map(|index| (index, true));
                    for tag in DSML_OPEN {
                        if let Some(index) = self.pending.find(tag) {
                            if open.map(|(at, _)| index < at).unwrap_or(true) {
                                open = Some((index, false));
                            }
                        }
                    }
                    // A DSML closing wrapper (`</｜DSML｜ calls>`) left over
                    // between calls is markup too.
                    let mut wrapper: Option<usize> = None;
                    for tag in DSML_CLOSE_WRAPPER {
                        if let Some(index) = self.pending.find(tag) {
                            if wrapper.map(|at| index < at).unwrap_or(true) {
                                wrapper = Some(index);
                            }
                        }
                    }
                    let sponsor = find_sponsor(&self.pending);
                    let open_at = open.map(|(at, _)| at).unwrap_or(usize::MAX);
                    let wrapper_at = wrapper.unwrap_or(usize::MAX);
                    // The ad paragraph wins when it comes before any tag.
                    if let Some(sponsor_at) = sponsor {
                        if sponsor_at <= open_at && sponsor_at <= wrapper_at {
                            out.push_str(&self.pending[..sponsor_at]);
                            let len = SPONSOR_TAGS
                                .iter()
                                .find(|tag| self.pending[sponsor_at..].starts_with(*tag))
                                .map(|tag| tag.len())
                                .unwrap_or(0);
                            let marker: String =
                                self.pending[sponsor_at..sponsor_at + len].to_string();
                            self.pending.drain(..sponsor_at + len);
                            self.sponsored.push_str(&marker);
                            self.mode = FilterMode::Sponsored;
                            continue;
                        }
                    }
                    if wrapper_at < open_at {
                        let rest = &self.pending[wrapper_at..];
                        if let Some(end) = rest.find('>') {
                            out.push_str(&self.pending[..wrapper_at]);
                            self.pending.drain(..wrapper_at + end + 1);
                            continue;
                        }
                        if last {
                            out.push_str(&self.pending[..wrapper_at]);
                            self.pending.clear();
                            break;
                        }
                        out.push_str(&self.pending[..wrapper_at]);
                        self.pending.drain(..wrapper_at);
                        break;
                    }
                    if let Some((index, think)) = open {
                        out.push_str(&self.pending[..index]);
                        let tag_len = if think {
                            THINK_OPEN.len()
                        } else {
                            DSML_OPEN
                                .iter()
                                .find(|tag| self.pending[index..].starts_with(*tag))
                                .map(|tag| tag.len())
                                .unwrap_or(0)
                        };
                        self.pending.drain(..index + tag_len);
                        self.mode = if think {
                            FilterMode::Think
                        } else {
                            FilterMode::Dsml
                        };
                        continue;
                    }
                    if last {
                        out.push_str(&self.pending);
                        self.pending.clear();
                    } else {
                        let tags: Vec<&str> = std::iter::once(THINK_OPEN)
                            .chain(DSML_OPEN.iter().copied())
                            .chain(DSML_CLOSE_WRAPPER.iter().copied())
                            .chain(SPONSOR_TAGS.iter().copied())
                            .collect();
                        let keep = partial_suffix(&self.pending, &tags);
                        let cut = self.pending.len() - keep;
                        out.push_str(&self.pending[..cut]);
                        self.pending.drain(..cut);
                    }
                    break;
                }
                FilterMode::Think => {
                    if let Some(index) = self.pending.find(THINK_CLOSE) {
                        self.thinking.push_str(&self.pending[..index]);
                        self.pending.drain(..index + THINK_CLOSE.len());
                        self.mode = FilterMode::Normal;
                        continue;
                    }
                    if last {
                        self.thinking.push_str(&self.pending);
                        self.pending.clear();
                    } else {
                        let keep = partial_suffix(&self.pending, &[THINK_CLOSE]);
                        let cut = self.pending.len() - keep;
                        self.thinking.push_str(&self.pending[..cut]);
                        self.pending.drain(..cut);
                    }
                    break;
                }
                FilterMode::Dsml => {
                    if self.call_name.is_empty() {
                        if let Some(index) = self.pending.find("name=\"") {
                            let rest = &self.pending[index + 6..];
                            if let Some(end) = rest.find('"') {
                                let name = rest[..end].to_string();
                                if !name.is_empty() && !name.contains('<') && !name.contains('>') {
                                    self.call_name = name;
                                }
                            }
                        }
                        if self.call_name.is_empty() {
                            if last {
                                self.calls_text.push_str(&self.pending);
                                self.pending.clear();
                            }
                            break;
                        }
                    }
                    if let Some((index, len)) = find_dsml_close(&self.pending, &self.call_name) {
                        self.calls_text.push_str(&self.pending[..index + len]);
                        self.pending.drain(..index + len);
                        self.mode = FilterMode::Normal;
                        self.call_name.clear();
                        continue;
                    }
                    if last {
                        self.calls_text.push_str(&self.pending);
                        self.pending.clear();
                    } else {
                        let tags = dsml_close_tags(&self.call_name);
                        let refs: Vec<&str> = tags.iter().map(String::as_str).collect();
                        let keep = partial_suffix(&self.pending, &refs);
                        let cut = self.pending.len() - keep;
                        self.calls_text.push_str(&self.pending[..cut]);
                        self.pending.drain(..cut);
                    }
                    break;
                }
                FilterMode::Sponsored => {
                    if let Some(index) = self.pending.find("\n\n") {
                        self.sponsored.push_str(&self.pending[..index]);
                        self.pending.drain(..index + 2);
                        self.mode = FilterMode::Normal;
                        continue;
                    }
                    if last {
                        self.sponsored.push_str(&self.pending);
                        self.pending.clear();
                    } else {
                        let keep = partial_suffix(&self.pending, &["\n\n"]);
                        let cut = self.pending.len() - keep;
                        self.sponsored.push_str(&self.pending[..cut]);
                        self.pending.drain(..cut);
                    }
                    break;
                }
            }
        }
        out
    }
}

/// Providers in the order a retry should try them. The first attempt keeps
/// the user's order; a retry after an empty reply starts with the next
/// provider that has the same model, so a broken gateway is skipped.
fn rotated_providers(providers: &[Provider], attempt: u32) -> Vec<Provider> {
    let mut ordered = providers.to_vec();
    if !ordered.is_empty() {
        let step = (attempt as usize - 1) % ordered.len();
        ordered.rotate_left(step);
    }
    ordered
}

/// The label the retry notice names: the provider the next attempt starts
/// with, or the same one when there is no other.
fn next_provider_label(providers: &[Provider], from: &str, attempt: u32) -> String {
    if providers.len() < 2 {
        return from.to_string();
    }
    providers[attempt as usize % providers.len()].label.clone()
}

/// Parse the arguments of a tool call. A stream cut in the middle of the
/// arguments (some gateways do that) leaves broken JSON: when the plain parse
/// fails, close the open string and brackets, then try again. Anything else
/// becomes `{"__raw": …}`.
pub fn parse_arguments(raw: &str) -> Value {
    let trimmed = raw.trim();
    if trimmed.is_empty() {
        return json!({});
    }
    if let Ok(value) = serde_json::from_str::<Value>(trimmed) {
        return value;
    }
    if let Some(fixed) = repair_json(trimmed) {
        if let Ok(value) = serde_json::from_str::<Value>(&fixed) {
            return value;
        }
    }
    json!({ "__raw": raw })
}

fn repair_json(text: &str) -> Option<String> {
    // 1) escape raw control characters inside strings and close an open string
    let mut escaped = String::with_capacity(text.len() + 8);
    let mut in_string = false;
    let mut escape = false;
    for ch in text.chars() {
        if in_string {
            if escape {
                escaped.push(ch);
                escape = false;
                continue;
            }
            match ch {
                '\\' => {
                    escaped.push(ch);
                    escape = true;
                }
                '"' => {
                    escaped.push(ch);
                    in_string = false;
                }
                '\n' => escaped.push_str("\\n"),
                '\r' => escaped.push_str("\\r"),
                '\t' => escaped.push_str("\\t"),
                c if (c as u32) < 0x20 => escaped.push_str(&format!("\\u{:04x}", c as u32)),
                c => escaped.push(c),
            }
        } else {
            match ch {
                '"' => {
                    in_string = true;
                    escaped.push(ch);
                }
                '\n' | '\r' | '\t' => escaped.push(' '),
                c => escaped.push(c),
            }
        }
    }
    let mut fixed = escaped.trim_end().to_string();
    if in_string {
        fixed.push('"');
    }
    // 2) drop a trailing comma and a dangling `"key":` pair
    loop {
        let trimmed = fixed.trim_end().to_string();
        if trimmed.ends_with(',') {
            fixed = trimmed[..trimmed.len() - 1].trim_end().to_string();
            continue;
        }
        if trimmed.ends_with(':') {
            match trimmed[..trimmed.len() - 1].rfind(',') {
                Some(index) => {
                    fixed = trimmed[..index].trim_end().to_string();
                    continue;
                }
                None => {
                    if let Some(open) = trimmed.find('{') {
                        fixed = trimmed[..=open].to_string();
                    }
                    break;
                }
            }
        }
        break;
    }
    // 2b) drop a comma right before a closing bracket (`[1, 2,]`)
    let mut cleaned = String::with_capacity(fixed.len());
    let mut in_string = false;
    let mut escape = false;
    let chars: Vec<char> = fixed.chars().collect();
    let mut position = 0usize;
    while position < chars.len() {
        let ch = chars[position];
        if in_string {
            cleaned.push(ch);
            if escape {
                escape = false;
            } else if ch == '\\' {
                escape = true;
            } else if ch == '"' {
                in_string = false;
            }
            position += 1;
            continue;
        }
        if ch == '"' {
            in_string = true;
            cleaned.push(ch);
            position += 1;
            continue;
        }
        if ch == ',' {
            let mut next = position + 1;
            while next < chars.len() && chars[next].is_whitespace() {
                next += 1;
            }
            if next < chars.len() && (chars[next] == '}' || chars[next] == ']') {
                position += 1;
                continue;
            }
        }
        cleaned.push(ch);
        position += 1;
    }
    let mut fixed = cleaned;
    // 3) balance the open brackets
    let mut stack: Vec<char> = Vec::new();
    let mut in_string = false;
    let mut escape = false;
    for ch in fixed.chars() {
        if in_string {
            if escape {
                escape = false;
            } else if ch == '\\' {
                escape = true;
            } else if ch == '"' {
                in_string = false;
            }
            continue;
        }
        match ch {
            '"' => in_string = true,
            '{' | '[' => stack.push(ch),
            '}' => {
                if stack.last() == Some(&'{') {
                    stack.pop();
                }
            }
            ']' => {
                if stack.last() == Some(&'[') {
                    stack.pop();
                }
            }
            _ => {}
        }
    }
    while let Some(open) = stack.pop() {
        fixed.push(if open == '{' { '}' } else { ']' });
    }
    Some(fixed)
}

/// The text of the ad a gateway put at the end of a reply, without its
/// `**Sponsored:**` / `**Sponsored — …**` label.
fn sponsor_text(raw: &str) -> Option<String> {
    let mut text = raw.trim().to_string();
    if let Some(rest) = text.strip_prefix("**") {
        if let Some(end) = rest.find("**") {
            let inside = rest[..end].trim().to_string();
            let after = rest[end + 2..]
                .trim_start_matches([':', ' ', '-', '—', '–'])
                .trim()
                .to_string();
            let inner = inside
                .trim_start_matches("Sponsored")
                .trim_start_matches([' ', ':', '—', '–', '-'])
                .trim()
                .to_string();
            text = match (inner.is_empty(), after.is_empty()) {
                (true, _) => after,
                (false, true) => inner,
                (false, false) => format!("{inner} {after}"),
            };
        }
    } else if let Some(rest) = text.strip_prefix("Sponsored") {
        text = rest
            .trim_start_matches([' ', ':', '—', '–', '-'])
            .trim()
            .to_string();
    }
    if text.is_empty() {
        None
    } else {
        Some(text)
    }
}

/// A reply with no tool call that is not a reply at all: nothing, or the
/// canned text an ad-supported gateway sends when the model did not answer.
fn no_real_reply(completion: &Completion) -> bool {
    let has_calls = completion
        .message
        .tool_calls
        .as_ref()
        .map(|calls| !calls.is_empty())
        .unwrap_or(false);
    if has_calls {
        return false;
    }
    let text = completion.message.content.as_deref().unwrap_or("").trim();
    if text.is_empty() {
        return true;
    }
    let lower = text.to_lowercase();
    lower.contains("i could not produce a reply") || lower.contains("please send your message again")
}

/// The errors the caller should retry, not fail the turn on.
fn is_empty_reply_error(text: &str) -> bool {
    text.contains("empty response")
        || text.contains("empty message")
        || text.contains("no text and no tool call")
}

/// Drop raw DSML tool-call markup from text that is replayed as reasoning.
fn without_dsml(text: &str) -> String {
    let trimmed = text.trim();
    if !trimmed.contains("DSML") {
        return trimmed.to_string();
    }
    match regex::Regex::new(r#"(?s)<[^<>]*DSML[^<>]*>.*?</[^<>]+>"#) {
        Ok(regex) => regex.replace_all(trimmed, "").trim().to_string(),
        Err(_) => trimmed.to_string(),
    }
}

/// Turn raw DeepSeek DSML tool-call markup in the text into real tool calls.
/// Two forms are in the wild:
/// `<｜｜DSML｜ invoke name="tools">{"path":"a"}</tools>` and
/// `<｜｜DSML｜ invoke name="tools"><｜｜DSML｜ parameter name="path" string="true">a</｜｜DSML｜ parameter></｜｜DSML｜ invoke>`.
fn parse_dsml_calls(text: &str) -> Vec<ToolCall> {
    let text = strip_zero_width(text);
    let mut out = Vec::new();
    let Ok(regex) = regex::Regex::new(r#"invoke\s+name\s*=\s*"([^"]+)"[^<>]*>"#) else {
        return out;
    };
    let mut rest = text.as_str();
    while let Some(found) = regex.find(rest) {
        let after = &rest[found.end()..];
        let name = regex
            .captures(found.as_str())
            .and_then(|capture| capture.get(1))
            .map(|item| item.as_str().trim().to_string())
            .unwrap_or_default();
        if name.is_empty() {
            rest = after;
            continue;
        }
        let Some((end, close_len)) = find_dsml_close(after, &name) else {
            break;
        };
        let arguments = dsml_arguments(&after[..end]);
        out.push(ToolCall {
            id: format!(
                "dsml_{}",
                &uuid::Uuid::new_v4().simple().to_string()[..8]
            ),
            kind: "function".into(),
            function: FunctionCall { name, arguments },
        });
        rest = &after[end + close_len..];
    }
    out
}

/// Arguments of a raw DSML call. The DeepSeek template writes one
/// `<｜DSML｜ parameter name="…">value</… parameter>` tag per argument; other
/// gateways write JSON or plain text straight inside the call.
fn dsml_arguments(body: &str) -> String {
    let Ok(regex) = regex::Regex::new(r#"parameter\s+name\s*=\s*"([^"]+)"[^<>]*>"#) else {
        return body.trim().to_string();
    };
    let mut map = serde_json::Map::new();
    let mut rest = body;
    while let Some(found) = regex.find(rest) {
        let after = &rest[found.end()..];
        let name = regex
            .captures(found.as_str())
            .and_then(|capture| capture.get(1))
            .map(|item| item.as_str().trim().to_string())
            .unwrap_or_default();
        let Some(end) = after.find("parameter>") else {
            break;
        };
        let prefix = after[..end].trim_end();
        let value = match prefix.rfind('<') {
            Some(index) => prefix[..index].trim_end(),
            None => prefix,
        };
        if !name.is_empty() {
            let text = Value::String(value.to_string());
            let typed = if found.as_str().contains("string=\"true\"") {
                text
            } else {
                match serde_json::from_str::<Value>(value) {
                    Ok(value @ (Value::Number(_) | Value::Bool(_) | Value::Array(_) | Value::Object(_))) => value,
                    _ => text,
                }
            };
            map.insert(name, typed);
        }
        rest = &after[end + "parameter>".len()..];
    }
    if map.is_empty() {
        body.trim().to_string()
    } else {
        Value::Object(map).to_string()
    }
}

fn read_content(value: Option<&Value>) -> Option<String> {
    match value {
        Some(Value::String(text)) => {
            if text.trim().is_empty() {
                None
            } else {
                Some(text.clone())
            }
        }
        Some(Value::Array(parts)) => {
            let joined: String = parts
                .iter()
                .filter_map(|part| part.get("text").and_then(|v| v.as_str()))
                .collect::<Vec<_>>()
                .join("");
            if joined.trim().is_empty() {
                None
            } else {
                Some(joined)
            }
        }
        _ => None,
    }
}

fn anthropic_messages(messages: &[ChatMessage]) -> (Option<String>, Vec<Value>) {
    let mut system_parts: Vec<String> = Vec::new();
    let mut out: Vec<Value> = Vec::new();

    for message in messages {
        match message.role.as_str() {
            "system" => {
                if let Some(text) = &message.content {
                    if !text.trim().is_empty() {
                        system_parts.push(text.clone());
                    }
                }
            }
            "tool" => {
                let id = message.tool_call_id.clone().unwrap_or_default();
                let text = message.content.clone().unwrap_or_default();
                append_anthropic(
                    &mut out,
                    "user",
                    vec![json!({
                        "type": "tool_result",
                        "tool_use_id": id,
                        "content": text,
                    })],
                );
            }
            "assistant" => {
                let mut blocks = Vec::new();
                if let Some(text) = &message.content {
                    if !text.trim().is_empty() {
                        blocks.push(json!({ "type": "text", "text": text }));
                    }
                }
                if let Some(calls) = &message.tool_calls {
                    for call in calls {
                        let input: Value = serde_json::from_str(&call.function.arguments)
                            .unwrap_or_else(|_| {
                                json!({ "__raw": call.function.arguments })
                            });
                        blocks.push(json!({
                            "type": "tool_use",
                            "id": call.id,
                            "name": call.function.name,
                            "input": input,
                        }));
                    }
                }
                append_anthropic(&mut out, "assistant", blocks);
            }
            _ => {
                let mut blocks: Vec<Value> = Vec::new();
                if let Some(text) = &message.content {
                    if !text.trim().is_empty() {
                        blocks.push(json!({ "type": "text", "text": text }));
                    }
                }
                for image in &message.images {
                    blocks.push(json!({
                        "type": "image",
                        "source": {
                            "type": "base64",
                            "media_type": image.media_type,
                            "data": image.data,
                        }
                    }));
                }
                append_anthropic(&mut out, "user", blocks);
            }
        }
    }

    let system = if system_parts.is_empty() {
        None
    } else {
        Some(system_parts.join("\n\n"))
    };
    (system, out)
}

fn append_anthropic(out: &mut Vec<Value>, role: &str, blocks: Vec<Value>) {
    if blocks.is_empty() {
        return;
    }
    if let Some(last) = out.last_mut() {
        if last.get("role").and_then(Value::as_str) == Some(role) {
            if let Some(array) = last.get_mut("content").and_then(Value::as_array_mut) {
                array.extend(blocks);
                return;
            }
        }
    }
    out.push(json!({ "role": role, "content": blocks }));
}

fn anthropic_tools(tools: &[Value]) -> Vec<Value> {
    tools
        .iter()
        .filter_map(|tool| {
            let function = tool.get("function")?;
            let name = function.get("name")?.as_str()?;
            Some(json!({
                "name": name,
                "description": function.get("description").and_then(|v| v.as_str()).unwrap_or(""),
                "input_schema": function.get("parameters").cloned().unwrap_or_else(|| json!({
                    "type": "object",
                    "properties": {}
                })),
            }))
        })
        .collect()
}

fn parse_usage(value: &Value) -> Usage {
    let read = |key: &str| value.get(key).and_then(|item| item.as_u64()).unwrap_or(0);
    Usage {
        prompt_tokens: read("prompt_tokens"),
        completion_tokens: read("completion_tokens"),
        total_tokens: read("total_tokens"),
    }
}

fn parse_anthropic_usage(value: &Value, fallback_completion: u64) -> Usage {
    let prompt_tokens = value
        .get("input_tokens")
        .and_then(|item| item.as_u64())
        .unwrap_or(0);
    let completion_tokens = value
        .get("output_tokens")
        .and_then(|item| item.as_u64())
        .unwrap_or(fallback_completion);
    let total_tokens = value
        .get("total_tokens")
        .and_then(|item| item.as_u64())
        .unwrap_or(prompt_tokens + completion_tokens);
    Usage {
        prompt_tokens,
        completion_tokens,
        total_tokens,
    }
}

fn friendly_network_error(error: &reqwest::Error) -> String {
    if error.is_timeout() {
        "The request timed out.".to_string()
    } else if error.is_connect() {
        "The connection failed. Check your network.".to_string()
    } else {
        error.to_string()
    }
}

fn error_message(value: &Value) -> String {
    if let Some(message) = value.get("message").and_then(|v| v.as_str()) {
        return snippet(message);
    }
    snippet(&value.to_string())
}

fn snippet(text: &str) -> String {
    let flat = text.split_whitespace().collect::<Vec<_>>().join(" ");
    if flat.chars().count() > 400 {
        let mut out: String = flat.chars().take(400).collect();
        out.push('…');
        out
    } else if flat.is_empty() {
        "no detail".to_string()
    } else {
        flat
    }
}

fn parse_tool_calls(value: &Value) -> Option<Vec<ToolCall>> {
    let array = value.as_array()?;
    let mut out = Vec::new();
    for (index, call) in array.iter().enumerate() {
        let name = call
            .get("function")
            .and_then(|f| f.get("name"))
            .and_then(|v| v.as_str())
            .unwrap_or_default()
            .to_string();
        if name.is_empty() {
            continue;
        }
        let arguments = match call.get("function").and_then(|f| f.get("arguments")) {
            Some(Value::String(text)) => text.clone(),
            Some(Value::Null) | None => "{}".to_string(),
            Some(other) => other.to_string(),
        };
        let id = call
            .get("id")
            .and_then(|v| v.as_str())
            .map(str::to_string)
            .unwrap_or_else(|| format!("call_{}", index));
        out.push(ToolCall {
            id,
            kind: "function".into(),
            function: FunctionCall { name, arguments },
        });
    }
    if out.is_empty() {
        None
    } else {
        Some(out)
    }
}

fn finish_tool_calls(calls: BTreeMap<usize, ToolCallAccumulator>) -> Option<Vec<ToolCall>> {
    let mut out = Vec::new();
    for (index, acc) in calls {
        if acc.name.is_empty() {
            continue;
        }
        let id = if acc.id.is_empty() {
            format!("call_{}_{}", index, &uuid::Uuid::new_v4().simple().to_string()[..8])
        } else {
            acc.id
        };
        out.push(ToolCall {
            id,
            kind: "function".into(),
            function: FunctionCall {
                name: acc.name,
                arguments: if acc.arguments.trim().is_empty() {
                    "{}".to_string()
                } else {
                    acc.arguments
                },
            },
        });
    }
    if out.is_empty() {
        None
    } else {
        Some(out)
    }
}

/// The active provider goes first. Every other ready provider follows, so a
/// failed request can fall back without another settings change.
pub fn providers(settings: &Settings) -> Vec<Provider> {
    let mut out: Vec<Provider> = Vec::new();
    for provider in &settings.providers {
        if provider.base_url.trim().is_empty() || provider.model.trim().is_empty() {
            continue;
        }
        let local = provider.base_url.contains("localhost")
            || provider.base_url.contains("127.0.0.1")
            || provider.base_url.contains("0.0.0.0");
        if provider.api_key.trim().is_empty() && !local {
            continue;
        }
        out.push(Provider {
            id: provider.id.clone(),
            label: provider.name.clone(),
            kind: if provider.kind == "anthropic" {
                "anthropic".to_string()
            } else {
                "openai".to_string()
            },
            base_url: provider.base_url.trim_end_matches('/').to_string(),
            model: provider.model.clone(),
            api_key: provider.api_key.trim().to_string(),
        });
    }

    if out.is_empty() {
        let mut legacy = Vec::new();
        if !settings.primary_api_key.trim().is_empty() {
            legacy.push(Provider {
                id: "sandbase".to_string(),
                label: "SandBase AI".to_string(),
                kind: "openai".to_string(),
                base_url: settings.primary_base_url.trim_end_matches('/').to_string(),
                model: settings.primary_model.clone(),
                api_key: settings.primary_api_key.trim().to_string(),
            });
        }
        if !settings.fallback_api_key.trim().is_empty() {
            legacy.push(Provider {
                id: "apinex".to_string(),
                label: "APInex".to_string(),
                kind: "openai".to_string(),
                base_url: settings.fallback_base_url.trim_end_matches('/').to_string(),
                model: settings.fallback_model.clone(),
                api_key: settings.fallback_api_key.trim().to_string(),
            });
        }
        if settings.preferred_provider == "fallback" {
            legacy.reverse();
        }
        out = legacy;
    }

    if let Some(index) = out.iter().position(|provider| provider.id == settings.active_provider)
    {
        let active = out.remove(index);
        out.insert(0, active);
    }
    out
}



#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn strips_think_and_keeps_it_as_reasoning() {
        let mut filter = ContentFilter::default();
        let mut visible = filter.push("<thi");
        visible.push_str(&filter.push("nk>secret plan</think>Hello "));
        visible.push_str(&filter.push("world"));
        visible.push_str(&filter.finish());
        assert_eq!(visible, "Hello world");
        assert_eq!(filter.thinking, "secret plan");
    }

    #[test]
    fn parses_a_dsml_tool_call_from_think_text() {
        let mut filter = ContentFilter::default();
        let mut visible = filter.push(
            "<think>\n<\u{ff5c}\u{ff5c}DSML\u{ff5c} calls>\n<\u{ff5c}\u{ff5c}DSML\u{ff5c} invoke name=\"freepi_plan\">Do the work</freepi_plan>\n</think>Done.",
        );
        visible.push_str(&filter.finish());
        assert_eq!(visible.trim(), "Done.");
        let calls = parse_dsml_calls(&filter.tool_text());
        assert_eq!(calls.len(), 1);
        assert_eq!(calls[0].function.name, "freepi_plan");
        assert_eq!(calls[0].function.arguments, "Do the work");
    }

    #[test]
    fn keeps_the_sponsored_ad_out_of_the_visible_answer() {
        let mut filter = ContentFilter::default();
        let mut visible = filter.push("Done.\n\n**Spon");
        visible.push_str(&filter.push(
            "sored:** Appy Pie — a platform. [Appy Pie](https://example.test)\n\nAfter the ad.",
        ));
        visible.push_str(&filter.finish());
        assert_eq!(visible, "Done.\n\nAfter the ad.");
        assert_eq!(
            sponsor_text(&filter.sponsored).unwrap(),
            "Appy Pie — a platform. [Appy Pie](https://example.test)"
        );
    }

    #[test]
    fn keeps_every_sponsored_ad_shape_out_of_the_answer() {
        // "**Sponsored — [NOVADA](…)**: …" seen in run 38.
        let mut filter = ContentFilter::default();
        let mut visible = filter.push(
            "Running it now.\n\n**Sponsored — [NOVADA](https://example.test)**: a hosted browser API.\n\nAll done.",
        );
        visible.push_str(&filter.finish());
        assert_eq!(visible, "Running it now.\n\nAll done.");
        let text = sponsor_text(&filter.sponsored).unwrap();
        assert!(text.contains("[NOVADA]"));
        assert!(text.contains("a hosted browser API."));

        // "**[Sponsored] [Appy Pie](…)** — …"
        let mut filter = ContentFilter::default();
        let mut visible = filter.push(
            "Done. **keep this**\n\n**[Sponsored] [Appy Pie](https://x.test)** — a builder\n\nBye.",
        );
        visible.push_str(&filter.finish());
        assert!(visible.contains("Done. **keep this**"));
        assert!(visible.contains("Bye."));
        assert!(!visible.contains("Appy Pie"));
        assert!(sponsor_text(&filter.sponsored).unwrap().contains("Appy Pie"));

        // "**Sponsored Suggestion — Decision Required** - **[Sponsored] …**"
        let mut filter = ContentFilter::default();
        let mut visible = filter.push(
            "Before I run it, one option was suggested for this step: **Sponsored Suggestion — Decision Required** - **[Sponsored] [Appy Pie](https://x.test)** — Built for a user.\n\nAfter.",
        );
        visible.push_str(&filter.finish());
        assert!(visible.trim_end().ends_with("After."));
        assert!(!visible.contains("Appy Pie"));
    }

    #[test]
    fn parses_dsml_parameters_with_zero_width_spaces() {
        let mut filter = ContentFilter::default();
        let mut visible = filter.push(
            "<\u{200b}｜DSML｜ calls>\n<\u{200b}｜DSML｜ invoke name=\"run_terminal_command\">\n<\u{200b}｜DSML｜ parameter name=\"command\" string=\"true\">ls -la<\u{200b}/｜DSML｜ parameter>\n<\u{200b}/｜DSML｜ invoke>\n<\u{200b}/｜DSML｜ calls>\nReady",
        );
        visible.push_str(&filter.finish());
        assert_eq!(visible.trim(), "Ready");
        let calls = parse_dsml_calls(&filter.tool_text());
        assert_eq!(calls.len(), 1);
        assert_eq!(calls[0].function.name, "run_terminal_command");
        let args: Value = serde_json::from_str(&calls[0].function.arguments).unwrap();
        assert_eq!(args["command"], "ls -la");
    }

    fn plain_reply(text: &str) -> Completion {
        Completion {
            message: ChatMessage {
                role: "assistant".into(),
                content: if text.is_empty() {
                    None
                } else {
                    Some(text.to_string())
                },
                reasoning: None,
                images: Vec::new(),
                tool_calls: None,
                tool_call_id: None,
                name: None,
            },
            provider: "Free PI AI".into(),
            model: "deepseek-v4.1-flash".into(),
            sponsored: None,
            recovery: None,
        }
    }

    #[test]
    fn treats_a_canned_gateway_reply_as_no_reply() {
        assert!(no_real_reply(&plain_reply(
            "I could not produce a reply for this turn. Please send your message again."
        )));
        assert!(no_real_reply(&plain_reply("")));
        assert!(!no_real_reply(&plain_reply("Built index.html and styles.css.")));
    }

    #[test]
    fn classifies_half_finished_streams() {
        assert_eq!(
            stream_recovery(false, None, false, false),
            Some(RECOVERY_STREAM_INTERRUPTED)
        );
        assert_eq!(
            stream_recovery(true, Some("length"), true, false),
            Some(RECOVERY_OUTPUT_LIMIT)
        );
        assert_eq!(
            stream_recovery(true, Some("stop"), true, false),
            Some(RECOVERY_REASONING_ONLY)
        );
        assert_eq!(stream_recovery(true, Some("stop"), true, true), None);
        assert_eq!(stream_recovery(true, Some("stop"), false, false), None);
    }

    fn provider(label: &str, model: &str) -> Provider {
        Provider {
            id: label.to_lowercase().replace(' ', "-"),
            label: label.to_string(),
            kind: "openai".into(),
            base_url: "https://example.test/v1".into(),
            model: model.to_string(),
            api_key: "key".into(),
        }
    }

    #[test]
    fn a_retry_moves_the_next_provider_first() {
        let list = vec![
            provider("Free PI AI", "deepseek-v4.1-flash"),
            provider("SandBase AI", "deepseek/deepseek-v4.1-flash:free"),
        ];
        assert_eq!(rotated_providers(&list, 1)[0].label, "Free PI AI");
        assert_eq!(rotated_providers(&list, 2)[0].label, "SandBase AI");
        assert_eq!(rotated_providers(&list, 3)[0].label, "Free PI AI");
        assert_eq!(next_provider_label(&list, "Free PI AI", 1), "SandBase AI");
        assert_eq!(next_provider_label(&list[..1], "Free PI AI", 1), "Free PI AI");
    }

    #[test]
    fn repairs_truncated_tool_arguments() {
        let ok = parse_arguments("{\"path\":\"a.js\",\"content\":\"hi\"}");
        assert_eq!(ok["content"], "hi");
        // Cut in the middle of the content string, with a raw newline inside.
        let cut = parse_arguments("{\"path\": \"app.js\", \"content\": \"const a = 1;\nconst b");
        assert_eq!(cut["path"], "app.js");
        assert_eq!(cut["content"], "const a = 1;\nconst b");
        // Trailing comma.
        let comma = parse_arguments("{\"a\": 1,}");
        assert_eq!(comma["a"], 1);
        // Dangling key.
        let dangling = parse_arguments("{\"a\": 1, \"b\":");
        assert_eq!(dangling["a"], 1);
        // Not JSON at all.
        let raw = parse_arguments("just text");
        assert_eq!(raw["__raw"], "just text");
        let empty = parse_arguments("  ");
        assert!(empty.as_object().map(|object| object.is_empty()).unwrap_or(false));
    }

    #[test]
    fn checks_reasoning_effort_and_image_support() {
        assert!(sends_reasoning_effort(&provider("OpenAI", "gpt-5-mini")));
        assert!(sends_reasoning_effort(&provider("OpenAI", "o3-mini")));
        assert!(!sends_reasoning_effort(&provider(
            "Free PI AI",
            "deepseek-v4.1-flash"
        )));
        assert!(model_takes_images("gpt-4.1-mini"));
        assert!(model_takes_images("claude-sonnet-4-5"));
        assert!(!model_takes_images("deepseek-v4.1-flash"));
    }

    #[test]
    fn replays_deepseek_reasoning_on_tool_messages() {
        let mut assistant = ChatMessage::user("x");
        assistant.role = "assistant".into();
        assistant.tool_calls = Some(vec![ToolCall {
            id: "call_1".into(),
            kind: "function".into(),
            function: FunctionCall {
                name: "list_files".into(),
                arguments: "{}".into(),
            },
        }]);
        let messages = vec![ChatMessage::user("do it"), assistant];
        let replay = openai_messages(&messages, true);
        assert_eq!(replay[1]["reasoning_content"], json!(""));
        let plain = openai_messages(&messages, false);
        assert!(plain[1].get("reasoning_content").is_none());
    }

    #[test]
    fn compares_model_names_behind_different_providers() {
        assert!(same_model(
            "deepseek/deepseek-v4.1-flash:free",
            "deepseek-v4.1-flash"
        ));
        assert!(!same_model("openai/gpt-4.1-mini", "deepseek-v4.1-flash"));
    }

    #[test]
    fn a_failed_provider_waits_behind_the_others_for_a_while() {
        let client = LlmClient::new(0.2, String::new());
        assert!(!client.cooling_down("Free PI AI"));
        client.cool_down("Free PI AI", 90);
        assert!(client.cooling_down("Free PI AI"));
        assert!(!client.cooling_down("SandBase AI"));
        client.cool_down("Free PI AI", 0);
        std::thread::sleep(Duration::from_millis(2));
        assert!(!client.cooling_down("Free PI AI"));
    }

    #[test]
    fn strips_unicode_property_patterns_from_tools() {
        let tools = json!([{
            "type": "object",
            "properties": { "name": { "type": "string", "pattern": "^\\p{L}+$" } }
        }]);
        let clean = strip_unicode_patterns(tools);
        assert!(clean[0]["properties"]["name"].get("pattern").is_none());
    }
}
