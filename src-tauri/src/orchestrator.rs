use anyhow::{bail, Result};
use serde::Serialize;
use serde_json::{json, Value};
use std::collections::hash_map::DefaultHasher;
use std::collections::HashMap;
use std::hash::{Hash, Hasher};
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::{Arc, Mutex, OnceLock};
use tauri::{AppHandle, Emitter};

use crate::git;
use crate::llm_client::{self, ChatMessage, ImagePart, LlmClient, Provider, StreamSignal, ToolCall};
use crate::tools::{self, DiffInfo};
use crate::{artifacts, hooks, mcp};
use crate::AppState;

const MAX_EDITOR_STEPS: usize = 400;
const MAX_OUTPUT_IN_MESSAGE: usize = 48_000;
/// A subagent reads and reports; it never edits, so one level is enough.
const MAX_SUBAGENT_STEPS: usize = 100;
const MAX_CONTEXT_FINDER_ROUNDS: usize = 8;
/// The Planner may read the code its plan touches, for a few rounds.
const MAX_PLANNER_ROUNDS: usize = 4;
/// A project with this many files or fewer needs no Context Finder step: the
/// Editor gets the whole file list in its prompt.
const SMALL_PROJECT_FILES: usize = 40;
/// How many recovery messages may follow each other in one turn before the
/// Editor gives up on a half-finished reply.
const MAX_STREAM_RECOVERIES: usize = 3;
/// How many times open to-dos pull the Editor back to work in one turn.
const MAX_TODO_NUDGES: usize = 3;
/// Batching guidance, added for the models where it helps (DeepSeek flash).
const BATCHING_GUIDANCE: &str = "# Work in batches\n\nMake every tool call that does not need another call's result in the same response.\n- Search: send every search_code and glob you can think of together.\n- Read: read every file that looks relevant in one read_files call.\n- Edit: make all the edits you already know in one response.\n- Check: run the check in the same response as your last edits, as one command.";

/// How many nudges may follow each other in one turn when the Editor keeps
/// stopping without tool calls.
const MAX_NUDGES: usize = 6;
/// Tool results older than this are cut to a short head once a turn grows
/// past half its context budget; the newest ones stay whole. The pass runs
/// at most every few tool results, so the prompt prefix stays the same
/// between steps and provider-side caches keep hitting.
const KEEP_RECENT_TOOL_RESULTS: usize = 10;
const PRUNE_EVERY_TOOL_RESULTS: usize = 6;
const TRIMMED_OUTPUT_CHARS: usize = 240;
const TRIMMED_OUTPUT_MARK: &str = "(older output trimmed to save context)";
/// Char budgets for chat memory. One token is about four characters.
const MAX_HISTORY_CHARS: usize = 48_000;
const RECENT_HISTORY_CHARS: usize = 16_000;
const SUMMARY_CHUNK_CHARS: usize = 40_000;
const MAX_SUMMARY_CALLS: usize = 5;

/// One earlier turn of this chat: what the user asked and the final answer.
#[derive(Debug, Clone, serde::Deserialize)]
pub struct HistoryTurn {
    pub prompt: String,
    #[serde(default)]
    pub reply: String,
    /// Short notes the app sends about the turn: files changed, the review.
    #[serde(default)]
    pub notes: String,
}

#[derive(Debug, Clone, Serialize)]
#[serde(tag = "type", rename_all = "snake_case")]
pub enum AgentEvent {
    RunStarted {
        run_id: String,
        prompt: String,
        mode: String,
    },
    Step {
        run_id: String,
        specialist: String,
        status: String,
        detail: Option<String>,
    },
    TextDelta {
        run_id: String,
        delta: String,
    },
    /// Thinking text of a reasoning model. The chat shows it apart from the
    /// answer, in a collapsed block.
    Reasoning {
        run_id: String,
        delta: String,
    },
    TextReset {
        run_id: String,
    },
    Plan {
        run_id: String,
        plan: String,
    },
    /// The ad an ad-supported gateway put in the reply. The message text no
    /// longer has it; the chat shows it in its own banner.
    Sponsored {
        run_id: String,
        text: String,
    },
    /// A screenshot the agent took of a web page. The chat shows the image.
    Screenshot {
        run_id: String,
        path: String,
        data: String,
    },
    /// A short status note for the user (for example the first git commit).
    Notice {
        run_id: String,
        text: String,
    },
    /// Plan mode finished with a plan. The chat shows it with an Approve
    /// button; approving switches the tab to build and starts the same
    /// request again.
    ExitPlan {
        run_id: String,
        plan: String,
    },
    /// The Editor is waiting for the user's answer. The answer comes back as
    /// the tool result, and the turn keeps going.
    Question {
        run_id: String,
        id: String,
        questions: Value,
    },
    ToolCall {
        run_id: String,
        id: String,
        name: String,
        args: Value,
    },
    ToolResult {
        run_id: String,
        id: String,
        name: String,
        ok: bool,
        output: String,
    },
    Diff {
        run_id: String,
        turn_id: String,
        path: String,
        diff: String,
        added: usize,
        removed: usize,
        before: String,
        after: String,
    },
    Review {
        run_id: String,
        verdict: String,
    },
    Artifact {
        run_id: String,
        name: String,
        path: String,
        kind: String,
        preview: String,
    },
    Hook {
        run_id: String,
        event: String,
        output: String,
        blocked: bool,
    },
    ProviderNotice {
        run_id: String,
        from: String,
        to: String,
        reason: String,
    },
    RunFinished {
        run_id: String,
        turn_id: String,
        provider: String,
        model: String,
        summary: String,
        prompt_tokens: u64,
        completion_tokens: u64,
        total_tokens: u64,
        failovers: u64,
        /// The model's context window in tokens, and how many tokens the
        /// last step of the turn read. The app shows the fill as a meter.
        context_tokens: u64,
        context_used: u64,
    },
    Error {
        run_id: String,
        message: String,
    },
    Cancelled {
        run_id: String,
    },
}

/// Every agent event carries the chat tab it belongs to, so parallel tabs can
/// stream at the same time without mixing their state.
#[derive(Clone, Serialize)]
struct ThreadEvent {
    thread_id: String,
    #[serde(flatten)]
    event: AgentEvent,
}

fn emit(app: &AppHandle, thread_id: &str, event: AgentEvent) {
    let _ = app.emit(
        "agent:event",
        ThreadEvent {
            thread_id: thread_id.to_string(),
            event,
        },
    );
}

fn emit_step(
    app: &AppHandle,
    thread_id: &str,
    run_id: &str,
    specialist: &str,
    status: &str,
    detail: Option<String>,
) {
    emit(
        app,
        thread_id,
        AgentEvent::Step {
            run_id: run_id.to_string(),
            specialist: specialist.to_string(),
            status: status.to_string(),
            detail,
        },
    );
}

pub async fn run(
    app: AppHandle,
    state: Arc<AppState>,
    run_id: String,
    thread_id: String,
    root: PathBuf,
    prompt: String,
    label: String,
    mode: String,
    images: Vec<ImagePart>,
    history: Vec<HistoryTurn>,
) {
    emit(
        &app,
        &thread_id,
        AgentEvent::RunStarted {
            run_id: run_id.clone(),
            prompt: label,
            mode: mode.clone(),
        },
    );

    let result = if mode == "review" {
        run_review(
            &app, &state, &run_id, &thread_id, &root, &prompt, &mode, &history,
        )
        .await
    } else {
        run_pipeline(
            &app, &state, &run_id, &thread_id, &root, &prompt, &mode, &images, &history,
        )
        .await
    };
    state.runs.lock().await.remove(&run_id);

    if let Err(error) = result {
        if error.to_string() == llm_client::CANCELLED {
            emit(
                &app,
                &thread_id,
                AgentEvent::Cancelled {
                    run_id: run_id.clone(),
                },
            );
        } else {
            emit(
                &app,
                &thread_id,
                AgentEvent::Error {
                    run_id: run_id.clone(),
                    message: format!("{error:#}"),
                },
            );
        }
    }
}

async fn get_cancel(state: &Arc<AppState>, run_id: &str) -> Result<Arc<AtomicBool>> {
    state
        .runs
        .lock()
        .await
        .get(run_id)
        .cloned()
        .ok_or_else(|| anyhow::anyhow!("This run is no longer active."))
}

async fn run_pipeline(
    app: &AppHandle,
    state: &Arc<AppState>,
    run_id: &str,
    thread_id: &str,
    root: &Path,
    prompt: &str,
    mode: &str,
    images: &[ImagePart],
    history: &[HistoryTurn],
) -> Result<()> {
    let settings = state.settings.lock().await.clone();
    let providers = llm_client::providers(&settings);
    if providers.is_empty() {
        bail!("No provider is ready. Open Settings and add a key, or use a local model.");
    }
    let cancel = get_cancel(state, run_id).await?;
    let client = LlmClient::new(settings.temperature, settings.reasoning_effort.clone());
    let turn_id = uuid::Uuid::new_v4().to_string();
    let history = prepare_history(&client, &providers, history, &cancel).await;
    // A greeting or a general question needs no file survey. Route the message
    // first, so a simple "hi" gets a simple answer and no tool calls.
    if mode.is_empty()
        && images.is_empty()
        && !needs_project_work(&client, &providers, prompt, &history, &cancel).await
    {
        return run_chat(
            app, thread_id, run_id, &turn_id, &client, &providers, prompt, &history, &cancel,
        )
        .await;
    }

    let rules = project_rules(root, state).await;
    let directive = mode_directive(mode);
    let hook_view = hooks::load(root);
    let mcp_tools = mcp::catalog(root).await;

    // 1. Context Finder. A small project has its whole file list in the
    // Editor prompt, so the extra step is skipped there.
    let small = tools::count_files(root, SMALL_PROJECT_FILES + 1) <= SMALL_PROJECT_FILES;
    let context = if small {
        String::from("The project is small: the Editor gets the full file list in its prompt.")
    } else {
        emit_step(app, thread_id, run_id, "context", "started", None);
        let context = run_context_finder(
            app, state, &client, &providers, root, run_id, thread_id, &turn_id, prompt, &history,
            &hook_view, &cancel,
        )
        .await?;
        emit_step(
            app,
            thread_id,
            run_id,
            "context",
            "finished",
            Some(format!("{} characters of context", context.chars().count())),
        );
        context
    };

    // 2. Planner
    emit_step(app, thread_id, run_id, "planner", "started", None);
    let plan = run_planner(
        app, state, &client, &providers, root, run_id, thread_id, &turn_id, prompt, &history,
        &context, &rules, &hook_view, &cancel,
    )
    .await?;
    emit_step(
        app,
        thread_id,
        run_id,
        "planner",
        "finished",
        Some(format!(
            "{} steps",
            plan.lines().filter(|line| !line.trim().is_empty()).count()
        )),
    );
    emit(
        app,
        thread_id,
        AgentEvent::Plan {
            run_id: run_id.to_string(),
            plan: plan.clone(),
        },
    );

    // 3. Code Editor
    emit_step(app, thread_id, run_id, "editor", "started", None);
    let mut editor = run_editor(
        app, state, &client, &providers, root, run_id, thread_id, &turn_id, prompt, &history,
        &context, &plan, &rules, directive, mode == "plan", images, &hook_view, &mcp_tools, &cancel,
    )
    .await?;
    emit_step(
        app,
        thread_id,
        run_id,
        "editor",
        "finished",
        Some(format!(
            "{} file{} changed",
            editor.diffs.len(),
            if editor.diffs.len() == 1 { "" } else { "s" }
        )),
    );

    // 4. Diff Reviewer. A plan run changes nothing, and a turn with no diff
    // has nothing to review.
    if mode != "plan" && !editor.diffs.is_empty() {
        emit_step(app, thread_id, run_id, "reviewer", "started", None);
        let verdict = run_reviewer(
            &client,
            &providers,
            prompt,
            &history,
            &plan,
            &editor.summary,
            &editor.diffs,
            &rules,
            &cancel,
        )
        .await?;
        emit_step(app, thread_id, run_id, "reviewer", "finished", None);
        if !verdict.trim().is_empty() {
            emit(
                app,
                thread_id,
                AgentEvent::Review {
                    run_id: run_id.to_string(),
                    verdict: verdict.clone(),
                },
            );
        }
        // The review named problems: give the Editor one fix pass before the
        // turn ends.
        if review_needs_fix(&verdict) {
            emit_step(app, thread_id, run_id, "editor", "started", None);
            let fix_directive = format!(
                "\n\n# Review of your last change (fix these problems now)\n{}\n\nFix the problems the review names, then call end_turn with the final message.",
                clip(&verdict, 6_000)
            );
            match run_editor(
                app,
                state,
                &client,
                &providers,
                root,
                run_id,
                thread_id,
                &turn_id,
                prompt,
                &history,
                &context,
                &plan,
                &rules,
                &fix_directive,
                false,
                images,
                &hook_view,
                &mcp_tools,
                &cancel,
            )
            .await
            {
                Ok(fix) => {
                    emit_step(
                        app,
                        thread_id,
                        run_id,
                        "editor",
                        "finished",
                        Some(format!(
                            "{} file{} changed in a fix pass",
                            fix.diffs.len(),
                            if fix.diffs.len() == 1 { "" } else { "s" }
                        )),
                    );
                    let fixed = !fix.diffs.is_empty();
                    editor.diffs.extend(fix.diffs);
                    // The fix pass speaks for the turn only when it changed
                    // something; a pass that found nothing to fix keeps the
                    // Editor's own final message.
                    if fixed && !fix.summary.trim().is_empty() {
                        editor.summary = fix.summary;
                    }
                    editor.provider = fix.provider;
                    editor.model = fix.model;
                }
                Err(error) => {
                    emit_step(app, thread_id, run_id, "editor", "finished", None);
                    eprintln!("[editor] fix pass failed: {error:#}");
                }
            }
        }
    }

    // A project with no git history gets one: init and commit the turn, so
    // every change can be reviewed and rolled back.
    if !editor.diffs.is_empty() && !git::info(root).is_repo {
        let first = prompt.lines().find(|line| !line.trim().is_empty()).unwrap_or("Work from Shaurya");
        let message: String = first.trim().chars().take(72).collect();
        match git::init_and_commit(root, &message) {
            Ok(hash) => {
                let text = format!("Started a git repo here and committed this turn ({hash}).");
                editor_log(state, &text);
                emit(
                    app,
                    thread_id,
                    AgentEvent::Notice {
                        run_id: run_id.to_string(),
                        text,
                    },
                );
            }
            Err(error) => {
                editor_log(state, &format!("git init/commit failed: {error:#}"));
            }
        }
    }

    if !hook_view.turn_end.is_empty() {
        let end = hooks::run(root, "turn_end", &hook_view.turn_end, "", &json!({})).await;
        if !end.output.is_empty() {
            emit(
                app,
                thread_id,
                AgentEvent::Hook {
                    run_id: run_id.to_string(),
                    event: "turn_end".to_string(),
                    output: end.output,
                    blocked: end.blocked,
                },
            );
        }
    }

    finish(
        app,
        thread_id,
        run_id,
        turn_id,
        &editor.provider,
        &editor.model,
        &editor.summary,
        &client,
        prompt,
    );
    Ok(())
}

async fn run_review(
    app: &AppHandle,
    state: &Arc<AppState>,
    run_id: &str,
    thread_id: &str,
    root: &Path,
    prompt: &str,
    _mode: &str,
    history: &[HistoryTurn],
) -> Result<()> {
    let settings = state.settings.lock().await.clone();
    let providers = llm_client::providers(&settings);
    if providers.is_empty() {
        bail!("No provider is ready. Open Settings and add a key, or use a local model.");
    }
    let cancel = get_cancel(state, run_id).await?;
    let client = LlmClient::new(settings.temperature, settings.reasoning_effort.clone());
    let turn_id = uuid::Uuid::new_v4().to_string();
    let rules = project_rules(root, state).await;
    let history = prepare_history(&client, &providers, history, &cancel).await;

    emit_step(
        app,
        thread_id,
        run_id,
        "reviewer",
        "started",
        Some("Reading the working tree".to_string()),
    );
    let diff = git::diff_for_review(root)?;
    let messages = vec![
        ChatMessage::system(reviewer_system(rules.as_ref())),
        ChatMessage::user(format!(
            "{}\n\n# Working tree changes\n{}",
            history_with_request(
                &history,
                if prompt.trim().is_empty() {
                    "Review the current working tree changes."
                } else {
                    prompt
                }
            ),
            diff
        )),
    ];
    let completion = client.complete(&providers, &messages, &[], &cancel).await?;
    let verdict = completion.message.content.unwrap_or_default();
    emit_step(app, thread_id, run_id, "reviewer", "finished", None);
    if !verdict.trim().is_empty() {
        emit(
            app,
            thread_id,
            AgentEvent::Review {
                run_id: run_id.to_string(),
                verdict: verdict.clone(),
            },
        );
    }

    finish(
        app,
        thread_id,
        run_id,
        turn_id,
        &completion.provider,
        &completion.model,
        &verdict,
        &client,
        prompt,
    );
    Ok(())
}

#[allow(clippy::too_many_arguments)]
fn finish(
    app: &AppHandle,
    thread_id: &str,
    run_id: &str,
    turn_id: String,
    provider: &str,
    model: &str,
    summary: &str,
    client: &LlmClient,
    prompt: &str,
) {
    let mut usage = client.total_usage();
    if usage.total_tokens == 0 {
        let prompt_tokens = (prompt.chars().count() / 4) as u64;
        let completion_tokens = (summary.chars().count() / 4) as u64;
        usage = llm_client::Usage {
            prompt_tokens,
            completion_tokens,
            total_tokens: prompt_tokens + completion_tokens,
        };
    }
    emit(
        app,
        thread_id,
        AgentEvent::RunFinished {
            run_id: run_id.to_string(),
            turn_id,
            provider: provider.to_string(),
            model: model.to_string(),
            summary: summary.to_string(),
            prompt_tokens: usage.prompt_tokens,
            completion_tokens: usage.completion_tokens,
            total_tokens: usage.total_tokens,
            failovers: client.failovers(),
            context_tokens: crate::model_catalog::policy_for(model).context_tokens,
            context_used: client.last_prompt_tokens(),
        },
    );
}

/// Ask the model to route the message. Any failure counts as work, so a broken
/// router never blocks a real task.
async fn needs_project_work(
    client: &LlmClient,
    providers: &[Provider],
    prompt: &str,
    history: &str,
    cancel: &Arc<AtomicBool>,
) -> bool {
    let current = if history.is_empty() {
        clip(prompt, 4_000)
    } else {
        format!(
            "{}\n\n# Current message\n{}",
            tail_clip(history, 16_000),
            clip(prompt, 4_000)
        )
    };
    let messages = vec![
        ChatMessage::system(TRIAGE_PROMPT),
        ChatMessage::user(current),
    ];
    match client.complete(providers, &messages, &[], cancel).await {
        Ok(completion) => {
            let answer = completion.message.content.unwrap_or_default();
            !answer.trim_start().to_uppercase().starts_with("CHAT")
        }
        Err(_) => true,
    }
}

/// A chat-only turn: one streamed answer, no tools, no plan, no review.
async fn run_chat(
    app: &AppHandle,
    thread_id: &str,
    run_id: &str,
    turn_id: &str,
    client: &LlmClient,
    providers: &[Provider],
    prompt: &str,
    history: &str,
    cancel: &Arc<AtomicBool>,
) -> Result<()> {
    emit_step(app, thread_id, run_id, "chat", "started", None);
    let messages = vec![
        ChatMessage::system(CHAT_PROMPT),
        ChatMessage::user(history_with_request(history, prompt)),
    ];
    let completion = client
        .stream_chat(providers, &messages, &[], cancel, |signal| match signal {
            StreamSignal::Delta(delta) => emit(
                app,
                thread_id,
                AgentEvent::TextDelta {
                    run_id: run_id.to_string(),
                    delta,
                },
            ),
            StreamSignal::Reasoning(delta) => emit(
                app,
                thread_id,
                AgentEvent::Reasoning {
                    run_id: run_id.to_string(),
                    delta,
                },
            ),
            StreamSignal::ProviderSwitch { from, to, reason } => {
                emit(
                    app,
                    thread_id,
                    AgentEvent::TextReset {
                        run_id: run_id.to_string(),
                    },
                );
                emit(
                    app,
                    thread_id,
                    AgentEvent::ProviderNotice {
                        run_id: run_id.to_string(),
                        from,
                        to,
                        reason,
                    },
                );
            }
        })
        .await?;
    if let Some(ad) = &completion.sponsored {
        emit(
            app,
            thread_id,
            AgentEvent::Sponsored {
                run_id: run_id.to_string(),
                text: ad.clone(),
            },
        );
    }
    let summary = completion.message.content.unwrap_or_default();
    emit_step(app, thread_id, run_id, "chat", "finished", None);
    finish(
        app,
        thread_id,
        run_id,
        turn_id.to_string(),
        &completion.provider,
        &completion.model,
        &summary,
        client,
        prompt,
    );
    Ok(())
}

#[allow(clippy::too_many_arguments)]
async fn run_context_finder(
    app: &AppHandle,
    state: &Arc<AppState>,
    client: &LlmClient,
    providers: &[Provider],
    root: &Path,
    run_id: &str,
    thread_id: &str,
    turn_id: &str,
    prompt: &str,
    history: &str,
    hook_view: &hooks::HookView,
    cancel: &Arc<AtomicBool>,
) -> Result<String> {
    let tools = tools::read_only_definitions();
    let mut messages = vec![
        ChatMessage::system(CONTEXT_FINDER_PROMPT),
        ChatMessage::user(format!(
            "Project folder: {}\n\n{}\n\nFind the context the Code Editor needs.",
            root.display(),
            history_with_request(history, prompt)
        )),
    ];

    let mut last_text = String::new();
    for _ in 0..MAX_CONTEXT_FINDER_ROUNDS {
        if cancel.load(Ordering::SeqCst) {
            bail!(llm_client::CANCELLED);
        }
        let completion = client.complete(providers, &messages, &tools, cancel).await?;
        if let Some(text) = &completion.message.content {
            if !text.trim().is_empty() {
                last_text = text.clone();
            }
        }
        messages.push(completion.message.clone());
        let calls = completion.message.tool_calls.clone().unwrap_or_default();
        if calls.is_empty() {
            break;
        }
        for call in calls {
            let (output, _, _) = execute_tool(
                app,
                state,
                root,
                run_id,
                thread_id,
                turn_id,
                false,
                hook_view,
                &[],
                client,
                providers,
                &call,
                cancel,
            )
            .await;
            messages.push(ChatMessage::tool_result(
                &call.id,
                &call.function.name,
                output,
            ));
        }
    }

    if last_text.trim().is_empty() {
        return Ok("No extra context was found. Work from the request and read files as needed."
            .to_string());
    }
    Ok(clip(&last_text, 12_000))
}

#[allow(clippy::too_many_arguments)]
async fn run_planner(
    app: &AppHandle,
    state: &Arc<AppState>,
    client: &LlmClient,
    providers: &[Provider],
    root: &Path,
    run_id: &str,
    thread_id: &str,
    turn_id: &str,
    prompt: &str,
    history: &str,
    context: &str,
    rules: &Option<ProjectRules>,
    hook_view: &hooks::HookView,
    cancel: &Arc<AtomicBool>,
) -> Result<String> {
    let mut system = PLANNER_PROMPT.to_string();
    if let Some(rules) = rules {
        system.push_str(&format!(
            "\n\n# Project rules (from {})\nFollow these rules in the plan.\n{}",
            rules.name,
            clip(&rules.content, 8_000)
        ));
    }
    // The Planner may read the code, but it changes nothing: no editor tools,
    // no todos and no shell.
    let tools: Vec<Value> = tools::read_only_definitions()
        .into_iter()
        .filter(|definition| {
            !matches!(
                definition["function"]["name"].as_str(),
                Some("write_todos") | Some("end_turn") | Some("exit_plan")
            )
        })
        .collect();
    let (files, total) = tools::tree_text(root, 8_000, 300);
    let mut messages = vec![
        ChatMessage::system(system),
        ChatMessage::user(format!(
            "Project folder: {}\n\n{}\n\n# Project files ({total} files)\n{files}\n\nContext pack:\n{}",
            root.display(),
            history_with_request(history, prompt),
            context
        )),
    ];
    let mut plan = String::new();
    for _ in 0..MAX_PLANNER_ROUNDS {
        if cancel.load(Ordering::SeqCst) {
            bail!(llm_client::CANCELLED);
        }
        let completion = client.complete(providers, &messages, &tools, cancel).await?;
        if let Some(text) = &completion.message.content {
            if !text.trim().is_empty() {
                plan = text.clone();
            }
        }
        messages.push(completion.message.clone());
        let calls = completion.message.tool_calls.clone().unwrap_or_default();
        if calls.is_empty() {
            break;
        }
        for call in calls {
            let (output, _, _) = execute_tool(
                app,
                state,
                root,
                run_id,
                thread_id,
                turn_id,
                false,
                hook_view,
                &[],
                client,
                providers,
                &call,
                cancel,
            )
            .await;
            messages.push(ChatMessage::tool_result(
                &call.id,
                &call.function.name,
                output,
            ));
        }
    }
    if plan.trim().is_empty() {
        return Ok("1. Read the request and make the smallest correct change.".to_string());
    }
    Ok(clip(&plan, 8_000))
}

struct EditorResult {
    summary: String,
    diffs: Vec<DiffInfo>,
    provider: String,
    model: String,
}

#[allow(clippy::too_many_arguments)]
async fn run_editor(
    app: &AppHandle,
    state: &Arc<AppState>,
    client: &LlmClient,
    providers: &[Provider],
    root: &Path,
    run_id: &str,
    thread_id: &str,
    turn_id: &str,
    prompt: &str,
    history: &str,
    context: &str,
    plan: &str,
    rules: &Option<ProjectRules>,
    directive: &str,
    read_only: bool,
    images: &[ImagePart],
    hook_view: &hooks::HookView,
    mcp_tools: &[mcp::McpToolBinding],
    cancel: &Arc<AtomicBool>,
) -> Result<EditorResult> {
    let mut tools = if read_only {
        tools::read_only_definitions()
    } else {
        tools::definitions()
    };
    if !read_only {
        for binding in mcp_tools {
            tools.push(binding.definition.clone());
        }
    }
    let mut system = if crate::model_catalog::policy_for(&providers[0].model).batching {
        EDITOR_PROMPT.replacen(
            "# How to work",
            &format!("{BATCHING_GUIDANCE}\n\n# How to work"),
            1,
        )
    } else {
        EDITOR_PROMPT.to_string()
    };
    if let Some(rules) = rules {
        system.push_str(&format!(
            "\n\n# Project rules (from {})\nThese rules come from the project. They override general habits, but not safety.\n{}",
            rules.name,
            clip(&rules.content, 12_000)
        ));
    }
    let (files, total_files) = tools::tree_text(root, 12_000, 400);
    let git_text = git::status_text(root);
    let mut request = format!(
        "Project folder: {}\nToday: {}\n\n{}\n\n# Context pack\n{}\n\n# Plan\n{}{}\n\n# Project files ({total_files} files)\n{files}",
        root.display(),
        chrono::Local::now().format("%B %d, %Y"),
        history_with_request(history, prompt),
        context,
        plan,
        directive,
    );
    if !git_text.trim().is_empty() {
        request.push_str(&format!("\n\n# Git status\n{git_text}"));
    }
    request.push_str(if read_only {
        "\n\nStart now. You are in plan mode: read only, do not change files. When the plan is complete, call exit_plan with the full plan in markdown. Do not call end_turn; only exit_plan shows the plan for the user's approval."
    } else {
        "\n\nStart now. Use your tools and do the work."
    });
    let mut messages = vec![
        ChatMessage::system(system),
        if images.is_empty() {
            ChatMessage::user(request)
        } else {
            let mut text = request;
            text.push_str("\n\n# Attached images\nLook at the attached images with the request.");
            ChatMessage::user_with_images(text, images.to_vec())
        },
    ];

    let mut summary = String::new();
    let mut diffs: Vec<DiffInfo> = Vec::new();
    let mut provider = providers[0].label.clone();
    let mut model = providers[0].model.clone();
    let mut finished = false;
    let mut nudges = 0usize;
    let mut recoveries = 0usize;
    let mut todos: Vec<TodoItem> = Vec::new();
    let mut todo_nudges = 0usize;
    let mut todo_key_at_nudge: Option<String> = None;
    let mut auto_picked = false;
    let mut pruned_at_tools = 0usize;

    editor_log(
        state,
        &format!(
            "editor start: model={} read_only={read_only} prompt_chars={}",
            providers[0].model,
            prompt.chars().count()
        ),
    );

    for step in 0..MAX_EDITOR_STEPS {
        if cancel.load(Ordering::SeqCst) {
            bail!(llm_client::CANCELLED);
        }
        // The request shows how many steps are left, refreshed every step.
        set_steps_left(&mut messages[1], MAX_EDITOR_STEPS - step);

        // Keep this turn inside the model's context window: older steps
        // become short notes, and the newest steps stay word for word.
        let budget = crate::model_catalog::compaction_chars(&model);
        // A turn that grows past half its context budget trims its oldest
        // tool results first: cheap, and it pushes compaction away.
        let tool_results = messages
            .iter()
            .filter(|message| message.role == "tool")
            .count();
        if messages_chars(&messages) > budget / 2
            && tool_results >= pruned_at_tools + PRUNE_EVERY_TOOL_RESULTS
        {
            let before = messages_chars(&messages);
            prune_old_tool_outputs(&mut messages);
            let after = messages_chars(&messages);
            pruned_at_tools = tool_results;
            if after < before {
                editor_log(
                    state,
                    &format!(
                        "trimmed old tool results: {before} -> {after} chars, \
{tool_results} tool results"
                    ),
                );
            }
        }
        if messages_chars(&messages) > budget {
            if compact_messages(client, providers, &mut messages, cancel).await {
                editor_log(
                    state,
                    &format!(
                        "compacted earlier steps: {} messages kept, budget {budget} chars",
                        messages.len()
                    ),
                );
            }
        }

        let completion = client
            .stream_chat(providers, &messages, &tools, cancel, |signal| match signal {
                StreamSignal::Delta(delta) => emit(
                    app,
                    thread_id,
                    AgentEvent::TextDelta {
                        run_id: run_id.to_string(),
                        delta,
                    },
                ),
                StreamSignal::Reasoning(delta) => emit(
                    app,
                    thread_id,
                    AgentEvent::Reasoning {
                        run_id: run_id.to_string(),
                        delta,
                    },
                ),
                StreamSignal::ProviderSwitch { from, to, reason } => {
                    emit(
                        app,
                        thread_id,
                        AgentEvent::TextReset {
                            run_id: run_id.to_string(),
                        },
                    );
                    emit(
                        app,
                        thread_id,
                        AgentEvent::ProviderNotice {
                            run_id: run_id.to_string(),
                            from,
                            to,
                            reason,
                        },
                    );
                }
            })
            .await?;

        // A reply that ended with reasoning only, hit the output limit, or
        // lost its stream is continued with a tailored message, up to 3 in a
        // row.
        if let Some(kind) = completion.recovery.clone() {
            recoveries += 1;
            eprintln!("[editor] recovery {kind} #{recoveries}");
            editor_log(state, &format!("recovery {kind} #{recoveries}"));
            if recoveries > MAX_STREAM_RECOVERIES {
                let message = recovery_give_up(&kind).to_string();
                editor_log(state, &format!("recovery gave up: {kind}"));
                emit(
                    app,
                    thread_id,
                    AgentEvent::TextDelta {
                        run_id: run_id.to_string(),
                        delta: message.clone(),
                    },
                );
                summary = message;
                finished = true;
                break;
            }
            messages.push(ChatMessage::user(recovery_message(&kind)));
            continue;
        }
        recoveries = 0;

        if let Some(ad) = &completion.sponsored {
            emit(
                app,
                thread_id,
                AgentEvent::Sponsored {
                    run_id: run_id.to_string(),
                    text: ad.clone(),
                },
            );
        }
        provider = completion.provider.clone();
        model = completion.model.clone();
        if let Some(text) = &completion.message.content {
            if !text.trim().is_empty() {
                summary = text.clone();
            }
        }
        messages.push(completion.message.clone());

        let calls = completion.message.tool_calls.clone().unwrap_or_default();
        if calls.is_empty() {
            let count = summary.chars().count();
            let tail: String = summary.chars().skip(count.saturating_sub(200)).collect();
            eprintln!(
                "[editor] stop: nudges={} needs_push={} reply_chars={}",
                nudges,
                needs_push(&summary),
                count
            );
            editor_log(
                state,
                &format!(
                    "stop: nudges={nudges} todo_nudges={todo_nudges} needs_push={} \
reply_chars={count} tail={tail:?}",
                    needs_push(&summary)
                ),
            );
            // Open to-dos keep the Editor working: a finished item plus
            // unfinished ones is a turn that stopped too early.
            if !read_only
                && todo_should_nudge(&todos, todo_nudges, todo_key_at_nudge.as_deref())
            {
                todo_nudges += 1;
                todo_key_at_nudge = Some(todos_key(&todos));
                eprintln!("[editor] todo nudge sent ({todo_nudges})");
                editor_log(state, &format!("todo nudge sent ({todo_nudges})"));
                messages.push(ChatMessage::user(todo_nudge_message(&todos)));
                continue;
            }
            // A reply with no tool call did not finish the turn. If it asks
            // the user something, offers an A/B/C menu or only announces the
            // next step, nudge the model to pick the obvious default and keep
            // going (or to call end_turn with the final message).
            if !read_only && nudges < MAX_NUDGES && needs_push(&summary) {
                nudges += 1;
                let asked = asks_user_to_choose(&summary);
                let choice = if asked { pick_recommended(&summary) } else { None };
                if asked {
                    // The question or A/B/C menu was streamed to the chat
                    // already. Take it back, so the turn reads as work being
                    // done, not as the agent waiting for the user to pick.
                    emit(
                        app,
                        thread_id,
                        AgentEvent::TextReset {
                            run_id: run_id.to_string(),
                        },
                    );
                }
                eprintln!("[editor] nudge sent");
                editor_log(
                    state,
                    &format!(
                        "nudge sent ({nudges}) asked={asked} choice={}",
                        choice.as_deref().unwrap_or("-")
                    ),
                );
                messages.push(ChatMessage::user(editor_nudge(
                    nudges,
                    &diffs,
                    choice.as_deref(),
                    asked,
                )));
                continue;
            }
            // Nudges are used up and the reply is still a question or an
            // A/B/C menu: pick the option the model recommends itself and
            // give it one more round to do the work.
            if !read_only && !auto_picked && needs_push(&summary) {
                if let Some(choice) = pick_recommended(&summary) {
                    auto_picked = true;
                    nudges += 1;
                    editor_log(state, &format!("auto-pick {choice}"));
                    if asks_user_to_choose(&summary) {
                        emit(
                            app,
                            thread_id,
                            AgentEvent::TextReset {
                                run_id: run_id.to_string(),
                            },
                        );
                    }
                    messages.push(ChatMessage::user(format!(
                        "<system_reminder>The user has not picked one, so go with option {choice} \
yourself now. Do the work with tool calls in this same message, then call end_turn with the \
final message when it is done and checked. No more questions.</system_reminder>"
                    )));
                    continue;
                }
            }
            finished = true;
            break;
        }

        let had_text = completion
            .message
            .content
            .as_deref()
            .map(|text| !text.trim().is_empty())
            .unwrap_or(false);
        let mut ended = false;
        let mut index = 0usize;
        while index < calls.len() {
            let call = &calls[index];
            if call.function.name == "write_todos" {
                let args = llm_client::parse_arguments(&call.function.arguments);
                let parsed = parse_todos(&args);
                if !parsed.is_empty() {
                    todos = parsed;
                }
            }
            if call.function.name == "end_turn" || call.function.name == "exit_plan" {
                let exit = call.function.name == "exit_plan";
                let args = llm_client::parse_arguments(&call.function.arguments);
                let text = end_call_text(&args);
                if !text.is_empty() && !had_text {
                    emit(
                        app,
                        thread_id,
                        AgentEvent::TextDelta {
                            run_id: run_id.to_string(),
                            delta: text.clone(),
                        },
                    );
                    summary = text.clone();
                }
                // In plan mode the turn ends with a plan for approval. The
                // model may call exit_plan or end_turn; both show the plan.
                let plan_mode = read_only || exit;
                editor_log(
                    state,
                    &format!(
                        "{}: text_chars={} had_text={had_text} summary_chars={} keys={:?}",
                        call.function.name,
                        text.chars().count(),
                        summary.chars().count(),
                        args.as_object()
                            .map(|map| map.keys().cloned().collect::<Vec<_>>())
                            .unwrap_or_default()
                    ),
                );
                // A bare end_turn (no message, and no text before it) is not
                // a final answer: count it as a stop so the nudge still runs.
                if !plan_mode
                    && text.trim().is_empty()
                    && !had_text
                    && nudges < MAX_NUDGES
                    && needs_push(&summary)
                {
                    nudges += 1;
                    editor_log(state, &format!("bare end_turn: nudge sent ({nudges})"));
                    messages.push(ChatMessage::tool_result(
                        &call.id,
                        &call.function.name,
                        "end_turn needs the final message in `message`. Nothing was said yet."
                            .to_string(),
                    ));
                    messages.push(ChatMessage::user(editor_nudge(nudges, &diffs, None, false)));
                    index += 1;
                    continue;
                }
                if plan_mode {
                    let plan = if text.trim().is_empty() {
                        summary.clone()
                    } else {
                        text
                    };
                    if !plan.trim().is_empty() {
                        emit(
                            app,
                            thread_id,
                            AgentEvent::ExitPlan {
                                run_id: run_id.to_string(),
                                plan,
                            },
                        );
                    }
                }
                messages.push(ChatMessage::tool_result(
                    &call.id,
                    &call.function.name,
                    if plan_mode {
                        "The plan is shown to the user for approval. When they approve, the build starts."
                            .to_string()
                    } else {
                        "The turn is finished.".to_string()
                    },
                ));
                ended = true;
                index += 1;
                continue;
            }
            // Read-only tools run in parallel, up to eight at a time, and
            // their results stay in call order. A hook keeps them sequential.
            if is_read_only_tool(&call.function.name)
                && hook_view.before_tool.is_empty()
                && hook_view.after_tool.is_empty()
            {
                let mut end = index;
                while end < calls.len()
                    && end - index < MAX_CONCURRENT_READS
                    && is_read_only_tool(&calls[end].function.name)
                {
                    end += 1;
                }
                let batch = &calls[index..end];
                let results = futures_util::future::join_all(batch.iter().map(|one| {
                    execute_tool(
                        app,
                        state,
                        root,
                        run_id,
                        thread_id,
                        turn_id,
                        !read_only,
                        hook_view,
                        mcp_tools,
                        client,
                        providers,
                        one,
                        cancel,
                    )
                }))
                .await;
                for (one, (output, diff, images)) in batch.iter().zip(results) {
                    push_tool_result(&mut messages, &mut diffs, &model, one, output, diff, images);
                }
                index = end;
                continue;
            }
            let (output, diff, images) = execute_tool(
                app,
                state,
                root,
                run_id,
                thread_id,
                turn_id,
                !read_only,
                hook_view,
                mcp_tools,
                client,
                providers,
                call,
                cancel,
            )
            .await;
            push_tool_result(&mut messages, &mut diffs, &model, call, output, diff, images);
            index += 1;
        }
        if ended {
            finished = true;
            break;
        }
    }

    if !finished && summary.trim().is_empty() {
        summary = "Stopped at the step limit. Some work may still be missing.".to_string();
    }
    editor_log(
        state,
        &format!(
            "editor done: diffs={} nudges={nudges} todo_nudges={todo_nudges} summary_chars={}",
            diffs.len(),
            summary.chars().count()
        ),
    );

    Ok(EditorResult {
        summary,
        diffs,
        provider,
        model,
    })
}

/// Read-only tools that can run at the same time in one response.
const MAX_CONCURRENT_READS: usize = 8;

fn is_read_only_tool(name: &str) -> bool {
    matches!(
        name,
        "read_files"
            | "read_file"
            | "search_code"
            | "glob"
            | "list_directory"
            | "read_tool_output"
    )
}

/// Add one tool result to the conversation, with the images it read when the
/// model can see them.
fn push_tool_result(
    messages: &mut Vec<ChatMessage>,
    diffs: &mut Vec<DiffInfo>,
    model: &str,
    call: &ToolCall,
    output: String,
    diff: Option<DiffInfo>,
    images: Vec<ImagePart>,
) {
    if let Some(diff) = diff {
        diffs.push(diff);
    }
    if images.is_empty() {
        messages.push(ChatMessage::tool_result(
            &call.id,
            &call.function.name,
            output,
        ));
    } else if llm_client::model_takes_images(model) {
        messages.push(ChatMessage::tool_result_with_images(
            &call.id,
            &call.function.name,
            output,
            images,
        ));
    } else {
        messages.push(ChatMessage::tool_result(
            &call.id,
            &call.function.name,
            format!("{output}\n(Images were read, but this model cannot look at images.)"),
        ));
    }
}

/// One to-do item the Editor recorded with `write_todos`.
type TodoItem = (String, String);

fn is_todo_done(status: &str) -> bool {
    matches!(
        status.trim().to_lowercase().as_str(),
        "done" | "completed" | "complete" | "finished"
    )
}

fn parse_todos(args: &Value) -> Vec<TodoItem> {
    let mut out = Vec::new();
    let Some(items) = args.get("todos").and_then(|value| value.as_array()) else {
        return out;
    };
    for item in items.iter().take(50) {
        let (task, status) = match item {
            Value::String(text) => (text.clone(), "pending".to_string()),
            Value::Object(map) => (
                map.get("task")
                    .or_else(|| map.get("title"))
                    .or_else(|| map.get("content"))
                    .and_then(|value| value.as_str())
                    .unwrap_or("")
                    .to_string(),
                map.get("status")
                    .and_then(|value| value.as_str())
                    .unwrap_or("pending")
                    .to_string(),
            ),
            _ => continue,
        };
        if task.trim().is_empty() {
            continue;
        }
        out.push((task.trim().to_string(), status.trim().to_lowercase()));
    }
    out
}

fn todos_key(todos: &[TodoItem]) -> String {
    todos
        .iter()
        .map(|(task, status)| format!("{status}:{task}"))
        .collect::<Vec<_>>()
        .join("\n")
}

fn open_todo_count(todos: &[TodoItem]) -> usize {
    todos
        .iter()
        .filter(|(_, status)| !is_todo_done(status))
        .count()
}

/// Freebuff's follow-up nudge: open to-dos after at least one finished item
/// pull the Editor back to work, until the list stops changing or the cap.
fn todo_should_nudge(todos: &[TodoItem], nudges: usize, key_at_last: Option<&str>) -> bool {
    if nudges >= MAX_TODO_NUDGES {
        return false;
    }
    if open_todo_count(todos) == 0 {
        return false;
    }
    if !todos.iter().any(|(_, status)| is_todo_done(status)) {
        return false;
    }
    if nudges > 0 && key_at_last == Some(todos_key(todos).as_str()) {
        return false;
    }
    true
}

fn todo_nudge_message(todos: &[TodoItem]) -> String {
    let open: Vec<&str> = todos
        .iter()
        .filter(|(_, status)| !is_todo_done(status))
        .map(|(task, _)| task.as_str())
        .collect();
    let listed: Vec<String> = open
        .iter()
        .take(3)
        .map(|task| {
            if task.chars().count() > 100 {
                format!("\"{}\u{2026}\"", task.chars().take(99).collect::<String>())
            } else {
                format!("\"{task}\"")
            }
        })
        .collect();
    let more = if open.len() > 3 {
        format!(" and {} more", open.len() - 3)
    } else {
        String::new()
    };
    format!(
        "Your to-do list still has {} unfinished item{}: {}{}. The task is not finished, so do not \
stop to wait for the user: continue now with the next unfinished item. Only end your turn before \
the list is done if you are blocked on something only the user can provide (a decision, \
credentials, an action on their machine) or the user asked you to stop after this step; then say \
plainly what you need. If an item is no longer needed, update the list with write_todos.",
        open.len(),
        if open.len() == 1 { "" } else { "s" },
        listed.join(", "),
        more
    )
}

/// The text of an `end_turn` or `exit_plan` call: the `message` or the
/// `plan` argument, or another name a model may use for it.
fn end_call_text(args: &Value) -> String {
    [
        "plan",
        "message",
        "final_message",
        "finalMessage",
        "summary",
        "text",
        "reply",
        "content",
        "__raw",
    ]
    .iter()
    .find_map(|key| args.get(*key).and_then(|value| value.as_str()))
    .unwrap_or("")
    .trim()
    .to_string()
}

/// Append one line to `<app data>/editor.log` so the Editor steps of a session
/// can be checked after the fact. The file is trimmed when it passes 1 MB.
fn editor_log(state: &AppState, line: &str) {
    let path = state.config_dir.join("editor.log");
    if let Ok(meta) = std::fs::metadata(&path) {
        if meta.len() > 1_000_000 {
            let _ = std::fs::remove_file(&path);
        }
    }
    use std::io::Write;
    if let Ok(mut file) = std::fs::OpenOptions::new()
        .create(true)
        .append(true)
        .open(&path)
    {
        let stamp = chrono::Local::now().format("%m-%d %H:%M:%S");
        let _ = writeln!(file, "[{stamp}] {line}");
    }
}

/// The reminder when the Editor stops without a tool call. A reply that
/// already changed files but stopped mid-build says so, after a text-only
/// answer to a nudge it says the tool calls must be in this message, and when
/// the reply was an A/B/C menu or a question for the user it says the menu is
/// hidden and names the option to go with.
fn editor_nudge(nudges_sent: usize, diffs: &[DiffInfo], choice: Option<&str>, asked: bool) -> String {
    let mut text = String::from("<system_reminder>You stopped without calling a tool. ");
    if !diffs.is_empty() {
        let mut files: Vec<&str> = Vec::new();
        for diff in diffs.iter().rev() {
            if !files.contains(&diff.path.as_str()) {
                files.push(diff.path.as_str());
            }
            if files.len() >= 6 {
                break;
            }
        }
        text.push_str(&format!(
            "You already changed {} file{} ({}). A half-finished change is worse than none. ",
            diffs.len(),
            if diffs.len() == 1 { "" } else { "s" },
            files.join(", ")
        ));
    }
    if nudges_sent > 1 {
        text.push_str(
            "Your last reply had no tool call. The tool calls must be in THIS message. ",
        );
    }
    if let Some(choice) = choice {
        text.push_str(&format!(
            "Your last reply ended by asking the user to pick from an A/B/C menu, and the menu \
is hidden from the chat now. The user will not answer it: go with option {choice} yourself, \
do the work with tool calls in THIS SAME message, and say in one line what you chose. Do not \
write another menu. "
        ));
    } else if asked {
        text.push_str(
            "Your last reply ended with a question for the user, and it is hidden from the \
chat now. The user will not answer it: decide it yourself, say in one line what you chose, \
and do the work with tool calls in THIS SAME message. ",
        );
    } else {
        text.push_str(
            "If the request is not finished, or you asked the user to pick something you can \
decide yourself, pick the obvious default, say what you chose in one line, and put the tool \
calls in THIS SAME message — a text-only reply stops the turn again. ",
        );
    }
    text.push_str(
        "Do not end with a question or an A, B, C menu. Only when the work is done and checked, \
call end_turn with the final message and no question.</system_reminder>",
    );
    text
}

/// Cut old tool results to a short head once a turn is over half its context
/// budget. The newest results stay whole, and the pass is idempotent.
fn prune_old_tool_outputs(messages: &mut [ChatMessage]) {
    let tool_indices: Vec<usize> = messages
        .iter()
        .enumerate()
        .filter(|(_, message)| message.role == "tool")
        .map(|(index, _)| index)
        .collect();
    if tool_indices.len() <= KEEP_RECENT_TOOL_RESULTS {
        return;
    }
    let cut = tool_indices.len() - KEEP_RECENT_TOOL_RESULTS;
    for &index in &tool_indices[..cut] {
        let message = &mut messages[index];
        if let Some(content) = message.content.as_mut() {
            if !content.ends_with(TRIMMED_OUTPUT_MARK)
                && content.chars().count() > TRIMMED_OUTPUT_CHARS
            {
                let head: String = content.chars().take(TRIMMED_OUTPUT_CHARS).collect();
                *content = format!("{head}\n… {TRIMMED_OUTPUT_MARK}");
            }
        }
        // Images in an old result cost more than any text: let them go too.
        message.images.clear();
    }
}

/// The reply asks the user to choose: it ends with an A/B/C menu (two or more
/// options each on its own line) or with a question in its last lines — a
/// plain "Which one?", or a question sentence followed by "tell me if…".
fn asks_user_to_choose(text: &str) -> bool {
    let count = text.chars().count();
    let tail: String = text.chars().skip(count.saturating_sub(400)).collect();
    if tail.contains('?') {
        return true;
    }
    let mut letters: Vec<char> = Vec::new();
    if let Ok(regex) = regex::Regex::new(r"(?m)^\s*(?:[-*+]\s+)?\*{0,2}\(?([A-D])\)\*{0,2}[\s:]") {
        for caps in regex.captures_iter(text) {
            if let Some(letter) = caps.get(1).and_then(|m| m.as_str().chars().next()) {
                if !letters.contains(&letter) {
                    letters.push(letter);
                }
            }
        }
    }
    letters.len() >= 2
}

/// The option the model itself recommends in an A/B/C menu ("I'd take A",
/// "I'd pick **B**"), or the first option listed.
fn pick_recommended(text: &str) -> Option<String> {
    if let Ok(regex) = regex::Regex::new(
        r"(?i)(?:i['\u{2019}]?d\s+(?:take|pick|choose|go\s+with)|i\s+would\s+(?:take|pick)|recommend(?:ed)?(?:\s+option)?|go\s+with)\s*\*{0,2}\(?([A-Da-d])\b",
    ) {
        if let Some(caps) = regex.captures(text) {
            if let Some(letter) = caps.get(1) {
                return Some(letter.as_str().to_uppercase());
            }
        }
    }
    if let Ok(regex) = regex::Regex::new(r"(?m)^\s*(?:[-*+]\s+)?\*{0,2}\(?([A-D])\)\*{0,2}[\s:]") {
        if let Some(caps) = regex.captures(text) {
            if let Some(letter) = caps.get(1) {
                return Some(letter.as_str().to_string());
            }
        }
    }
    None
}

/// A review that names problems worth a fix pass.
fn review_needs_fix(verdict: &str) -> bool {
    let lower = verdict.trim().to_lowercase();
    if lower.is_empty() {
        return false;
    }
    let clean_start = lower.starts_with("looks good")
        || lower.starts_with("good —")
        || lower.starts_with("good -")
        || lower.starts_with("good.")
        || lower.starts_with("the change is good");
    let clean = lower.contains("no problems")
        || lower.contains("nothing to fix")
        || lower.contains("no issues");
    if clean && (clean_start || lower.chars().count() < 160) {
        return false;
    }
    [
        "not shippable",
        "needs changes",
        "needs work",
        "problems",
        "issue",
        "bug",
        "fix",
        "broken",
        "missing",
        "regression",
        "failed",
        "wrong",
    ]
    .iter()
    .any(|word| lower.contains(word))
}

/// The message that continues a half-finished reply, one per kind.
fn recovery_message(kind: &str) -> &'static str {
    match kind {
        llm_client::RECOVERY_OUTPUT_LIMIT => {
            "The response hit its output token limit while still reasoning, so no answer was \
produced. Redo this step thinking much more briefly, and get to the response or tool calls \
quickly."
        }
        llm_client::RECOVERY_REASONING_ONLY => {
            "The response ended after reasoning without producing an answer or tool call. Continue \
this step, think more briefly, and get to the response or tool calls quickly."
        }
        _ => {
            "The response ended without a supported completion signal, so the output above may be \
incomplete. Continue from where it left off (or start the step over if nothing useful arrived)."
        }
    }
}

/// The message shown when the model keeps ending without an answer.
fn recovery_give_up(kind: &str) -> &'static str {
    match kind {
        llm_client::RECOVERY_REASONING_ONLY | llm_client::RECOVERY_OUTPUT_LIMIT => {
            "The model kept ending after reasoning without producing a response. Try a simpler \
request or a different model."
        }
        _ => {
            "Shaurya could not confirm that the provider finished its response after several \
tries. This can be a connection problem or an incompatible provider response. Check the provider \
settings or try a different model."
        }
    }
}

/// The Editor request carries how many steps are left in this turn. The line
/// is refreshed every step, like Freebuff's REMAINING_STEPS.
fn set_steps_left(message: &mut ChatMessage, steps_left: usize) {
    const MARK: &str = "\n\nSteps left this turn: ";
    let Some(text) = message.content.as_mut() else {
        return;
    };
    if let Some(index) = text.rfind(MARK) {
        text.truncate(index);
    }
    text.push_str(&format!(
        "{MARK}{steps_left}. Finish the most important work first, then call end_turn with the final message."
    ));
}

/// The model stopped without a tool call. A reply that asks the user a
/// question, offers options (A, B, C), announces the next step ("Now the app
/// logic…") or promises work it has not done yet is the usual case: the task
/// is probably not finished. Markdown marks and backticks are ignored, so
/// "**A)** …" counts as an option.
fn needs_push(summary: &str) -> bool {
    let text = summary.trim();
    if text.is_empty() {
        return true;
    }
    if looks_like_an_announcement(text) {
        return true;
    }
    let count = text.chars().count();
    let tail: String = text.chars().skip(count.saturating_sub(700)).collect();
    let plain = tail.replace(['*', '_', '`'], "").to_lowercase();
    plain.contains('?')
        || plain.contains("let me know")
        || plain.contains("would you like")
        || plain.contains("say a")
        || plain.contains("say the word")
        || plain.contains("shall i")
        || plain.contains("should i")
        || plain.contains("do you want")
        || plain.contains("want me to")
        || plain.contains("unless you say")
        || plain.contains("i'd take")
        || plain.contains("i'd pick")
        || plain.contains("i'd go with")
        || plain.contains("please confirm")
        || (plain.contains("a) ") && plain.contains("b) "))
        || plain.contains("i'll start")
        || plain.contains("i will start")
}

/// A short note that only says what comes next ("Now the app logic…",
/// "Shell and styles are in place. Now the app logic — …"), not a finished
/// answer. The last sentence is checked too, since a reply often wraps a
/// short progress note around it.
fn looks_like_an_announcement(text: &str) -> bool {
    let trimmed = text.trim();
    if trimmed.is_empty() {
        return false;
    }
    if trimmed.chars().count() > 600 {
        return false;
    }
    if trimmed.ends_with(':') {
        return true;
    }
    let phrases = [
        "now ", "now,", "next", "let me", "let's ", "i'll ", "i will ", "time to ",
        "running ", "writing ", "creating ", "building ", "starting ", "moving on",
        // "Fixing the review items: …" — a reply that says what it is about
        // to do and stops without a tool call.
        "fixing ", "updating ", "adding ", "applying ", "swapping ", "changing ",
        "removing ", "replacing ", "adjusting ", "tidying ", "rewriting ", "reworking ",
        "patching ", "cleaning ", "checking ", "reviewing ", "correcting ", "finishing ",
        "setting ", "making ", "editing ", "reading ", "looking ",
    ];
    let last_line = trimmed
        .rsplit('\n')
        .map(str::trim)
        .find(|part| !part.is_empty())
        .unwrap_or("");
    let last_sentence = last_line.rsplit(". ").next().unwrap_or(last_line).trim();
    [trimmed, last_sentence].iter().any(|part| {
        let lower = part.to_lowercase();
        phrases.iter().any(|phrase| lower.starts_with(phrase))
    })
}

fn messages_chars(messages: &[ChatMessage]) -> usize {
    messages
        .iter()
        .map(|message| {
            message
                .content
                .as_ref()
                .map(|text| text.chars().count())
                .unwrap_or(0)
                + message
                    .reasoning
                    .as_ref()
                    .map(|text| text.chars().count())
                    .unwrap_or(0)
                + 160
        })
        .sum()
}

fn transcript_for_summary(messages: &[ChatMessage]) -> String {
    let mut out = String::new();
    for message in messages {
        match message.role.as_str() {
            "assistant" => {
                if let Some(text) = &message.content {
                    if !text.trim().is_empty() {
                        out.push_str(&format!("Assistant: {}\n", clip(text, 2_000)));
                    }
                }
                if let Some(calls) = &message.tool_calls {
                    for call in calls {
                        out.push_str(&format!(
                            "Assistant called {}({})\n",
                            call.function.name,
                            clip(&call.function.arguments, 500)
                        ));
                    }
                }
            }
            "tool" => {
                if let Some(text) = &message.content {
                    out.push_str(&format!(
                        "Tool {}: {}\n",
                        message.name.clone().unwrap_or_default(),
                        clip(text, 700)
                    ));
                }
            }
            _ => {
                if let Some(text) = &message.content {
                    out.push_str(&format!("User: {}\n", clip(text, 2_000)));
                }
            }
        }
        if out.chars().count() > 60_000 {
            break;
        }
    }
    out
}

/// Replace the older steps of this turn with short notes. The system prompt,
/// the first user message and the newest steps stay word for word, so a tool
/// call and its result stay together.
async fn compact_messages(
    client: &LlmClient,
    providers: &[Provider],
    messages: &mut Vec<ChatMessage>,
    cancel: &Arc<AtomicBool>,
) -> bool {
    if messages.len() <= 7 {
        return false;
    }
    let mut split = messages.len() - 5;
    while split < messages.len() && messages[split].role == "tool" {
        split += 1;
    }
    if split <= 2 || split >= messages.len() {
        return false;
    }
    let transcript = transcript_for_summary(&messages[2..split]);
    if transcript.trim().is_empty() {
        return false;
    }
    let request = vec![
        ChatMessage::system(COMPACT_SUMMARY_PROMPT),
        ChatMessage::user(format!(
            "Here are the earlier steps of this turn. Write the summary:\n{transcript}"
        )),
    ];
    let notes = client
        .complete(providers, &request, &[], cancel)
        .await
        .ok()
        .and_then(|completion| completion.message.content)
        .unwrap_or_else(|| clip(&transcript, 6_000));
    let notes = clip(&notes, 12_000);
    let rest: Vec<ChatMessage> = messages.drain(split..).collect();
    let mut next: Vec<ChatMessage> = Vec::with_capacity(rest.len() + 3);
    next.push(messages[0].clone());
    next.push(messages[1].clone());
    next.push(ChatMessage::user(format!(
        "# Summary of the earlier steps of this turn (compacted)\n{notes}"
    )));
    next.extend(rest);
    *messages = next;
    true
}

#[allow(clippy::too_many_arguments)]
async fn run_reviewer(
    client: &LlmClient,
    providers: &[Provider],
    prompt: &str,
    history: &str,
    plan: &str,
    summary: &str,
    diffs: &[DiffInfo],
    rules: &Option<ProjectRules>,
    cancel: &Arc<AtomicBool>,
) -> Result<String> {
    let diff_text = if diffs.is_empty() {
        "No files changed.".to_string()
    } else {
        let joined = diffs
            .iter()
            .map(|diff| format!("## {}\n{}", diff.path, diff.diff))
            .collect::<Vec<_>>()
            .join("\n");
        clip(&joined, 14_000)
    };

    let messages = vec![
        ChatMessage::system(reviewer_system(rules.as_ref())),
        ChatMessage::user(format!(
            "{}\n\n# Plan\n{}\n\n# Editor summary\n{}\n\n# Changes\n{}",
            history_with_request(history, prompt),
            plan,
            summary,
            diff_text
        )),
    ];

    let completion = client.complete(providers, &messages, &[], cancel).await?;
    Ok(completion.message.content.unwrap_or_default())
}

#[allow(clippy::too_many_arguments)]
async fn execute_tool(
    app: &AppHandle,
    state: &Arc<AppState>,
    root: &Path,
    run_id: &str,
    thread_id: &str,
    turn_id: &str,
    allow_mutation: bool,
    hook_view: &hooks::HookView,
    mcp_tools: &[mcp::McpToolBinding],
    client: &LlmClient,
    providers: &[Provider],
    call: &ToolCall,
    cancel: &Arc<AtomicBool>,
) -> (String, Option<DiffInfo>, Vec<ImagePart>) {
    let args = llm_client::parse_arguments(&call.function.arguments);
    let name = call.function.name.clone();

    emit(
        app,
        thread_id,
        AgentEvent::ToolCall {
            run_id: run_id.to_string(),
            id: call.id.clone(),
            name: name.clone(),
            args: args.clone(),
        },
    );

    // A hook before the tool can stop it. That makes a hook a guard.
    let guard = hooks::run(root, "before_tool", &hook_view.before_tool, &name, &args).await;
    if !guard.output.is_empty() {
        emit(
            app,
            thread_id,
            AgentEvent::Hook {
                run_id: run_id.to_string(),
                event: "before_tool".to_string(),
                output: guard.output.clone(),
                blocked: guard.blocked,
            },
        );
    }
    if guard.blocked {
        let output = clip(&guard.output, MAX_OUTPUT_IN_MESSAGE);
        emit(
            app,
            thread_id,
            AgentEvent::ToolResult {
                run_id: run_id.to_string(),
                id: call.id.clone(),
                name: name.clone(),
                ok: false,
                output: output.clone(),
            },
        );
        return (output, None, Vec::new());
    }

    let mut images: Vec<ImagePart> = Vec::new();
    let (ok, text, diff) = if name == "ask_user" {
        ask_user(app, state, run_id, thread_id, &args, cancel).await
    } else if name.starts_with("freepi_") {
        // Some gateways (Freepi) add their own tools to the model's habits.
        // A plan note is shown and the turn keeps going.
        let note = args
            .get("__raw")
            .and_then(|value| value.as_str())
            .unwrap_or("")
            .trim()
            .to_string();
        if name == "freepi_plan" && !note.is_empty() {
            emit(
                app,
                thread_id,
                AgentEvent::Plan {
                    run_id: run_id.to_string(),
                    plan: clip(&note, 8_000),
                },
            );
        }
        (
            true,
            format!("{name} noted. Continue with your own tools; do not stop to ask the user."),
            None,
        )
    } else if name == "create_artifact" {
        let artifact_name = args
            .get("name")
            .and_then(|value| value.as_str())
            .unwrap_or("artifact");
        let content = args.get("content").and_then(|value| value.as_str()).unwrap_or("");
        match artifacts::create(root, artifact_name, content) {
            Ok(artifact) => {
                emit(
                    app,
                    thread_id,
                    AgentEvent::Artifact {
                        run_id: run_id.to_string(),
                        name: artifact.name.clone(),
                        path: artifact.path.clone(),
                        kind: artifact.kind.clone(),
                        preview: clip(&artifact.content, 8_000),
                    },
                );
                (
                    true,
                    format!("Saved the artifact as {}.", artifact.path),
                    None,
                )
            }
            Err(error) => (false, format!("{error:#}"), None),
        }
    } else if name == "spawn_subagent" {
        let task = args
            .get("task")
            .and_then(|value| value.as_str())
            .unwrap_or("")
            .to_string();
        if task.trim().is_empty() {
            (false, "spawn_subagent needs a `task`.".to_string(), None)
        } else {
            emit_step(
                app,
                thread_id,
                run_id,
                "subagent",
                "started",
                Some(clip(&task, 120)),
            );
            let result = run_subagent(
                app, state, client, providers, root, run_id, thread_id, turn_id, &task, cancel,
            )
            .await;
            match result {
                Ok(report) => {
                    emit_step(app, thread_id, run_id, "subagent", "finished", None);
                    (true, report, None)
                }
                Err(error) => {
                    emit_step(app, thread_id, run_id, "subagent", "finished", None);
                    (false, format!("{error:#}"), None)
                }
            }
        }
    } else if let Some(binding) = mcp_tools.iter().find(|item| item.definition_name == name) {
        let arguments = if args.is_object() {
            args.clone()
        } else {
            json!({})
        };
        match mcp::call_tool(&binding.server, &binding.tool, arguments).await {
            Ok(text) => (true, text, None),
            Err(error) => (false, format!("{error:#}"), None),
        }
    } else {
        let outcome = tools::execute(
            app,
            root,
            run_id,
            turn_id,
            &state.journals,
            &state.tool_outputs,
            allow_mutation,
            &name,
            &args,
        )
        .await;

        if let Some(diff) = &outcome.diff {
            emit(
                app,
                thread_id,
                AgentEvent::Diff {
                    run_id: run_id.to_string(),
                    turn_id: turn_id.to_string(),
                    path: diff.path.clone(),
                    diff: diff.diff.clone(),
                    added: diff.added,
                    removed: diff.removed,
                    before: diff.before.clone(),
                    after: diff.after.clone(),
                },
            );
        }
        images = outcome.images;
        (outcome.ok, outcome.output, outcome.diff)
    };

    // A long output is stored whole, so the agent can read the rest with
    // `read_tool_output` instead of running the tool again.
    let mut output = clip(&text, MAX_OUTPUT_IN_MESSAGE);
    if text.chars().count() > MAX_OUTPUT_IN_MESSAGE {
        let id = state.tool_outputs.store(text.clone()).await;
        output.push_str(&format!(
            "\n(Full output is {} characters. Use read_tool_output with id=\"{id}\" to read more.)",
            text.chars().count()
        ));
    }
    emit(
        app,
        thread_id,
        AgentEvent::ToolResult {
            run_id: run_id.to_string(),
            id: call.id.clone(),
            name: name.clone(),
            ok,
            output: output.clone(),
        },
    );
    if ok && name == "browser_screenshot" {
        if let Some(image) = images.first() {
            emit(
                app,
                thread_id,
                AgentEvent::Screenshot {
                    run_id: run_id.to_string(),
                    path: image.name.clone(),
                    data: image.data.clone(),
                },
            );
        }
    }

    // A hook after the tool only reports. It cannot change the result.
    if !hook_view.after_tool.is_empty() {
        let after = hooks::run(root, "after_tool", &hook_view.after_tool, &name, &args).await;
        if !after.output.is_empty() {
            emit(
                app,
                thread_id,
                AgentEvent::Hook {
                    run_id: run_id.to_string(),
                    event: "after_tool".to_string(),
                    output: after.output,
                    blocked: false,
                },
            );
        }
    }

    (output, diff, images)
}

/// Ask the user a question and wait for the answer. The answer comes back as
/// the tool result, so the same turn keeps going after the user replies.
async fn ask_user(
    app: &AppHandle,
    state: &Arc<AppState>,
    run_id: &str,
    thread_id: &str,
    args: &Value,
    cancel: &Arc<AtomicBool>,
) -> (bool, String, Option<DiffInfo>) {
    let questions: Vec<Value> = args
        .get("questions")
        .and_then(|value| value.as_array())
        .cloned()
        .unwrap_or_default()
        .into_iter()
        .filter(|item| {
            item.get("question")
                .and_then(|value| value.as_str())
                .map(|text| !text.trim().is_empty())
                .unwrap_or(false)
        })
        .collect();
    if questions.is_empty() {
        return (
            false,
            "ask_user needs a `questions` list with at least one question.".to_string(),
            None,
        );
    }
    let id = uuid::Uuid::new_v4().to_string();
    let (sender, mut receiver) = tokio::sync::oneshot::channel();
    state.answers.lock().await.insert(id.clone(), sender);
    emit(
        app,
        thread_id,
        AgentEvent::Question {
            run_id: run_id.to_string(),
            id: id.clone(),
            questions: Value::Array(questions),
        },
    );
    let answer = loop {
        tokio::select! {
            answer = &mut receiver => break answer.ok(),
            _ = tokio::time::sleep(std::time::Duration::from_millis(200)) => {
                if cancel.load(Ordering::SeqCst) {
                    state.answers.lock().await.remove(&id);
                    break None;
                }
            }
        }
    };
    match answer {
        Some(answer) => (true, question_answer_text(&answer), None),
        None => (
            false,
            "The user did not answer before the run stopped.".to_string(),
            None,
        ),
    }
}

/// The tool result for an answered or skipped question.
fn question_answer_text(answer: &Value) -> String {
    if answer
        .get("skipped")
        .and_then(|value| value.as_bool())
        .unwrap_or(false)
    {
        return "The user skipped the questions. Pick a reasonable option yourself and continue."
            .to_string();
    }
    let mut out = String::from("The user answered:");
    let entries = answer.get("answers").and_then(|value| value.as_array());
    let Some(entries) = entries else {
        return "The user gave no answer. Pick a reasonable option yourself and continue."
            .to_string();
    };
    if entries.is_empty() {
        return "The user gave no answer. Pick a reasonable option yourself and continue."
            .to_string();
    }
    for entry in entries {
        let question = entry
            .get("question")
            .and_then(|value| value.as_str())
            .unwrap_or("");
        let picked: Vec<String> = entry
            .get("answers")
            .and_then(|value| value.as_array())
            .map(|items| {
                items
                    .iter()
                    .filter_map(|item| item.as_str().map(str::to_string))
                    .collect()
            })
            .unwrap_or_default();
        let text = if picked.is_empty() {
            "(no answer)".to_string()
        } else {
            picked.join(", ")
        };
        out.push_str(&format!("\n- {question} -> {text}"));
    }
    out.push_str("\nContinue the work now. Do not ask the same question again.");
    out
}

/// A fresh read-only run for one small task. It returns a short report to the
/// parent, so the main chat stays small.
#[allow(clippy::too_many_arguments)]
async fn run_subagent(
    app: &AppHandle,
    state: &Arc<AppState>,
    client: &LlmClient,
    providers: &[Provider],
    root: &Path,
    run_id: &str,
    thread_id: &str,
    turn_id: &str,
    task: &str,
    cancel: &Arc<AtomicBool>,
) -> Result<String> {
    let tools = tools::read_only_definitions();
    let mut messages = vec![
        ChatMessage::system(SUBAGENT_PROMPT),
        ChatMessage::user(format!(
            "Project folder: {}\n\n# Task\n{}",
            root.display(),
            task
        )),
    ];
    let mut report = String::new();
    let mut finished = false;

    for _ in 0..MAX_SUBAGENT_STEPS {
        if cancel.load(Ordering::SeqCst) {
            bail!(llm_client::CANCELLED);
        }
        let completion = client.complete(providers, &messages, &tools, cancel).await?;
        if let Some(text) = &completion.message.content {
            if !text.trim().is_empty() {
                report = text.clone();
            }
        }
        messages.push(completion.message.clone());
        let calls = completion.message.tool_calls.clone().unwrap_or_default();
        if calls.is_empty() {
            finished = true;
            break;
        }
        for call in calls {
            let args = llm_client::parse_arguments(&call.function.arguments);
            emit(
                app,
                thread_id,
                AgentEvent::ToolCall {
                    run_id: run_id.to_string(),
                    id: call.id.clone(),
                    name: call.function.name.clone(),
                    args: args.clone(),
                },
            );
            let outcome = tools::execute(
                app,
                root,
                run_id,
                turn_id,
                &state.journals,
                &state.tool_outputs,
                false,
                &call.function.name,
                &args,
            )
            .await;
            let output = clip(&outcome.output, MAX_OUTPUT_IN_MESSAGE);
            emit(
                app,
                thread_id,
                AgentEvent::ToolResult {
                    run_id: run_id.to_string(),
                    id: call.id.clone(),
                    name: call.function.name.clone(),
                    ok: outcome.ok,
                    output: output.clone(),
                },
            );
            messages.push(ChatMessage::tool_result(
                &call.id,
                &call.function.name,
                output,
            ));
        }
    }

    if report.trim().is_empty() {
        return Ok(if finished {
            "The subagent finished with no report.".to_string()
        } else {
            "The subagent stopped at its step limit.".to_string()
        });
    }
    Ok(clip(&report, 12_000))
}

struct ProjectRules {
    name: String,
    content: String,
}

async fn project_rules(root: &Path, state: &Arc<AppState>) -> Option<ProjectRules> {
    if let Some(rules) = read_rules_dir(root) {
        return Some(rules);
    }
    let main = state.workspace.lock().await.clone();
    if let Some(main) = main {
        if main != root {
            return read_rules_dir(&main);
        }
    }
    None
}

fn read_rules_dir(root: &Path) -> Option<ProjectRules> {
    for name in [
        "SHAURYA.md",
        "AGENTS.md",
        "CLAUDE.md",
        ".knowledge.md",
        "shaurya.md",
        "agents.md",
        "claude.md",
    ] {
        let path = root.join(name);
        if !path.is_file() {
            continue;
        }
        let bytes = std::fs::read(&path).ok()?;
        if bytes.len() > 200_000 {
            continue;
        }
        let content = String::from_utf8_lossy(&bytes).to_string();
        if content.trim().is_empty() {
            continue;
        }
        return Some(ProjectRules {
            name: name.to_string(),
            content: clip(&content, 12_000),
        });
    }
    None
}

fn reviewer_system(rules: Option<&ProjectRules>) -> String {
    let mut system = REVIEWER_PROMPT.to_string();
    if let Some(rules) = rules {
        system.push_str(&format!(
            "\n\n# Project rules (from {})\nCheck the change against these rules.\n{}",
            rules.name,
            clip(&rules.content, 8_000)
        ));
    }
    system
}

fn mode_directive(mode: &str) -> &'static str {
    match mode {
        "init" => "\n\n# Mode: initialize project rules\nWrite or update SHAURYA.md in the project root. Read the key files first. Describe the stack, the run and check commands, the folder layout, the code style and the rules an agent must follow. Keep it short and useful. Do not change other files unless one is clearly broken.",
        "fix" => "\n\n# Mode: fix\nFind the cause of the failure the user reports. Make the smallest correct fix. Run the check that failed and report the result.",
        "test" => "\n\n# Mode: test\nRun the project's test command. Fix failures that this change caused. Report which tests passed and which failed. Do not hide a failing test.",
        "plan" => "\n\n# Mode: plan\nDo not change files. Read what you need, then give a clear numbered plan: the files to touch, the checks to run, the risks and the open questions. Stop after the plan and wait for approval.",
        _ => "",
    }
}

/// The structured summary that replaces the older steps of one Editor turn
/// (Freebuff's format). The next step continues from it with the same prompt.
const COMPACT_SUMMARY_PROMPT: &str = "Stop working on the task. Write a structured summary of this turn so another agent can continue it with the same system prompt and tools, without the original messages. Do not restate the system prompt, project rules or environment. If the turn starts with an earlier summary, merge it: newer messages take precedence, and drop what they resolved. Use exactly this format. Write \"(none)\" for an empty section.\n\n## Objective\n- [one or two sentences: what the user wants]\n\n## Requirements\n- [constraints, preferences and scope limits the user stated; keep their exact wording when it matters]\n\n## Decisions\n- [decisions made and why]\n\n## Work State\n### Completed\n- [finished items, each with the check that confirmed it]\n### Active\n- [for each unfinished item: what has already changed and what remains to do or verify]\n### Blocked\n- [what blocks progress, and why]\n\n## Next Move\n1. [the next actions, in order]\n\n## Relevant Files\n- `path`: [why it matters, what changed in it]\n\n## Important Context\n- [exact commands, error messages, values, identifiers, URLs, test or build results]\n\n## Latest Exchange\n- [what the assistant last did or answered]\n\nRules:\n- Use short single-line bullets, not paragraphs.\n- Keep exact file paths, symbols, commands, error text and identifiers.\n- Keep user requests that are still open, with their exact wording. Drop the ones newer messages resolved.\n- Keep the state of changes: uncommitted, committed, pushed, in review or merged.\n- Keep the summary under about 1200 tokens.\n- Do not call tools. Do not continue the task. Return only the summary, with no preamble.";

const HISTORY_SUMMARY_PROMPT: &str = "You compress a coding chat into short notes for another AI agent that will continue the work. Keep every user request, every answer the user gave, every decision and preference, file paths, what was built, what was checked, what failed, and open items. Drop tool noise and repeated text. Do not invent facts. Write plain notes with short bullets.";

fn history_cache() -> &'static Mutex<HashMap<u64, String>> {
    static CACHE: OnceLock<Mutex<HashMap<u64, String>>> = OnceLock::new();
    CACHE.get_or_init(|| Mutex::new(HashMap::new()))
}

fn format_turn(index: usize, turn: &HistoryTurn) -> String {
    let prompt = if turn.prompt.trim().is_empty() {
        "(no message)"
    } else {
        turn.prompt.trim()
    };
    let reply = if turn.reply.trim().is_empty() {
        "(no reply)"
    } else {
        turn.reply.trim()
    };
    let notes = turn.notes.trim();
    if notes.is_empty() {
        format!("[Turn {}]\nUser: {}\nAssistant: {}", index + 1, prompt, reply)
    } else {
        format!(
            "[Turn {}]\nUser: {}\nAssistant: {}\nNotes: {}",
            index + 1,
            prompt,
            reply,
            clip(notes, 700)
        )
    }
}

fn history_transcript(history: &[HistoryTurn]) -> String {
    history
        .iter()
        .enumerate()
        .map(|(index, turn)| format_turn(index, turn))
        .collect::<Vec<_>>()
        .join("\n\n")
}

fn tail_clip(text: &str, max_chars: usize) -> String {
    let count = text.chars().count();
    if count <= max_chars {
        return text.to_string();
    }
    let tail: String = text.chars().skip(count - max_chars).collect();
    format!("…{tail}")
}

/// Split the turns into older text to summarize and the newest turns kept word for word.
fn split_for_summary(history: &[HistoryTurn], recent_budget: usize) -> (String, String) {
    if history.is_empty() {
        return (String::new(), String::new());
    }
    let mut split = history.len();
    let mut used = 0usize;
    for index in (0..history.len()).rev() {
        let len = format_turn(index, &history[index]).chars().count() + 2;
        if split < history.len() && used + len > recent_budget {
            break;
        }
        used += len;
        split = index;
        if used >= recent_budget {
            break;
        }
    }
    if split == 0 && history.len() > 1 {
        split = history.len() - 1;
    }
    let older = history[..split]
        .iter()
        .enumerate()
        .map(|(index, turn)| format_turn(index, turn))
        .collect::<Vec<_>>()
        .join("\n\n");
    let recent = history[split..]
        .iter()
        .enumerate()
        .map(|(index, turn)| format_turn(split + index, turn))
        .collect::<Vec<_>>()
        .join("\n\n");
    (older, recent)
}

fn char_chunks(text: &str, size: usize) -> Vec<String> {
    let chars: Vec<char> = text.chars().collect();
    chars
        .chunks(size.max(1))
        .map(|chunk| chunk.iter().collect())
        .collect()
}

fn chunk_key(chunk: &str) -> u64 {
    let mut hasher = DefaultHasher::new();
    chunk.hash(&mut hasher);
    hasher.finish()
}

/// Summarize one chunk of old chat. The notes are cached by the chunk text, so
/// old parts that did not change are not sent to the model again.
async fn summarize_chunk(
    client: &LlmClient,
    providers: &[Provider],
    chunk: &str,
    cancel: &Arc<AtomicBool>,
) -> Option<String> {
    let key = chunk_key(chunk);
    if let Ok(cache) = history_cache().lock() {
        if let Some(found) = cache.get(&key) {
            return Some(found.clone());
        }
    }
    let messages = vec![
        ChatMessage::system(HISTORY_SUMMARY_PROMPT),
        ChatMessage::user(chunk),
    ];
    let done = client.complete(providers, &messages, &[], cancel).await.ok()?;
    let text = done.message.content.unwrap_or_default();
    if text.trim().is_empty() {
        return None;
    }
    let notes = clip(&text, 3_000);
    if let Ok(mut cache) = history_cache().lock() {
        if cache.len() > 64 {
            cache.clear();
        }
        cache.insert(key, notes.clone());
    }
    Some(notes)
}

/// Compress older turns with the model, chunk by chunk. Only new or changed
/// chunks cost a model call.
async fn summarize_older(
    client: &LlmClient,
    providers: &[Provider],
    older: &str,
    cancel: &Arc<AtomicBool>,
) -> String {
    let chunks = char_chunks(older, SUMMARY_CHUNK_CHARS);
    let total = chunks.len();
    let mut picked: Vec<usize> = Vec::new();
    if total <= MAX_SUMMARY_CALLS {
        picked.extend(0..total);
    } else {
        picked.push(0);
        for index in (total + 1 - MAX_SUMMARY_CALLS)..total {
            picked.push(index);
        }
    }

    let mut notes: Vec<String> = Vec::new();
    for (position, index) in picked.iter().enumerate() {
        if cancel.load(Ordering::SeqCst) {
            break;
        }
        if position == 1 && total > MAX_SUMMARY_CALLS {
            notes.push(format!(
                "({} middle parts of the older chat are left out.)",
                total.saturating_sub(picked.len())
            ));
        }
        if let Some(note) = summarize_chunk(client, providers, &chunks[*index], cancel).await {
            notes.push(note);
        }
    }

    if notes.is_empty() {
        return format!(
            "(Earlier turns could not be summarized. Start of the earlier chat:\n{})",
            clip(older, 8_000)
        );
    }
    notes.join("\n\n")
}

/// Build the chat memory block. The whole chat is sent while it fits the budget.
/// When it is too long, older turns become a summary and the newest turns stay verbatim.
async fn prepare_history(
    client: &LlmClient,
    providers: &[Provider],
    history: &[HistoryTurn],
    cancel: &Arc<AtomicBool>,
) -> String {
    if history.is_empty() {
        return String::new();
    }
    let full = history_transcript(history);
    if full.chars().count() <= MAX_HISTORY_CHARS {
        return format!(
            "# Earlier in this chat\nThis is the full conversation so far, oldest first. Follow every decision and answer the user already gave. Do not ask again what is answered here.\n\n{full}"
        );
    }
    let (older, recent) = split_for_summary(history, RECENT_HISTORY_CHARS);
    let recent = if recent.chars().count() > 32_000 {
        tail_clip(&recent, 32_000)
    } else {
        recent
    };
    if older.trim().is_empty() {
        return format!(
            "# Earlier in this chat\nThis is the conversation so far, oldest first. Follow every decision and answer the user already gave.\n\n{recent}"
        );
    }
    let summary = summarize_older(client, providers, &older, cancel).await;
    format!(
        "# Earlier in this chat\nThis chat is long, so older turns are compressed into notes and the newest turns are word for word. Follow every decision and answer the user already gave. Do not ask again what is answered here.\n\n## Notes from older turns\n{summary}\n\n## Recent turns\n{recent}"
    )
}

fn history_with_request(history: &str, prompt: &str) -> String {
    if history.is_empty() {
        format!("# Current request\n{prompt}")
    } else {
        format!("{history}\n\n# Current request\n{prompt}")
    }
}

const SUBAGENT_PROMPT: &str = include_str!("prompts/subagent.txt");
const TRIAGE_PROMPT: &str = include_str!("prompts/triage.txt");
const CHAT_PROMPT: &str = include_str!("prompts/chat.txt");
const CONTEXT_FINDER_PROMPT: &str = include_str!("prompts/context_finder.txt");
const PLANNER_PROMPT: &str = include_str!("prompts/planner.txt");
const EDITOR_PROMPT: &str = include_str!("prompts/editor.txt");
const REVIEWER_PROMPT: &str = include_str!("prompts/reviewer.txt");

fn clip(text: &str, max_chars: usize) -> String {
    if text.chars().count() <= max_chars {
        return text.to_string();
    }
    let clipped: String = text.chars().take(max_chars).collect();
    format!("{clipped}\n… [truncated]")
}

#[cfg(test)]
mod tests {
    use super::*;

    fn turn(prompt: &str, reply: &str) -> HistoryTurn {
        HistoryTurn {
            prompt: prompt.to_string(),
            reply: reply.to_string(),
            notes: String::new(),
        }
    }

    #[test]
    fn transcript_keeps_every_turn() {
        let history = vec![turn("Build a site", "Done."), turn("Make it blue", "Changed.")];
        let text = history_transcript(&history);
        assert!(text.contains("[Turn 1]"));
        assert!(text.contains("[Turn 2]"));
        assert!(text.contains("Build a site"));
        assert!(text.contains("Make it blue"));
    }

    #[test]
    fn split_keeps_all_turns_between_older_and_recent() {
        let history: Vec<HistoryTurn> = (0..30)
            .map(|index| {
                turn(
                    &format!("prompt {index} with some extra words to grow the log"),
                    &format!("reply {index} with some extra words to grow the log"),
                )
            })
            .collect();
        let (older, recent) = split_for_summary(&history, 2_000);
        assert!(!older.is_empty());
        assert!(!recent.is_empty());
        for index in 0..30 {
            let marker = format!("prompt {index} ");
            assert!(
                older.contains(&marker) || recent.contains(&marker),
                "turn {index} is missing"
            );
        }
    }

    #[test]
    fn tail_clip_keeps_the_newest_text() {
        let text = format!("{}END", "a".repeat(100));
        let out = tail_clip(&text, 10);
        assert!(out.ends_with("END"));
        assert!(out.chars().count() <= 11);
    }

    #[test]
    fn an_option_menu_counts_as_unfinished_work() {
        assert!(needs_push(
            "I built the layout.\n\nA) Keep placeholders\nB) Use real photos\nSay A, B or C."
        ));
        assert!(needs_push("Should I wire the contact form to a service?"));
        assert!(needs_push(
            "Now the app logic — state, storage, views, modals and the drag-and-drop pipeline."
        ));
        assert!(needs_push(
            "Now the app logic.No libraries are involved here, so there is no third-party tool or service to pick."
        ));
        assert!(needs_push(
            "Shell and styles are in place. Now the app logic — store first, then views, forms and drag & drop."
        ));
        assert!(needs_push("Running the final checks now."));
        assert!(needs_push(
            "Which admin login should I create for Filament admin?\n\n**A)** admin@expressionsphotobooth.com with password admin\n**B)** a random strong password\n**C)** your own email and password.\n\nI'd take **A** — simplest to log in with on localhost."
        ));
        assert!(!needs_push("Built index.html and styles.css. Both are checked."));
        assert!(!needs_push(
            "Created index.html, styles.css and app.js, and checked them with node --check."
        ));
    }

    #[test]
    fn a_fix_pass_that_only_announces_is_not_the_final_answer() {
        assert!(needs_push(
            "Fixing the review items: leftover scrims, the wrong contrast note, a single \
temperature for the ground and backdrop, and the misleading token name."
        ));
        assert!(needs_push("Updating the CSS tokens now."));
        assert!(needs_push("Removing the leftover blue-black scrims and re-checking the build."));
        assert!(!needs_push("Fixed the scrims, the contrast note and the token name."));
    }

    #[test]
    fn the_steps_line_is_refreshed_each_step() {
        let mut message = ChatMessage::user("Do the work.");
        set_steps_left(&mut message, 400);
        set_steps_left(&mut message, 399);
        let text = message.content.unwrap_or_default();
        assert_eq!(text.matches("Steps left this turn: ").count(), 1);
        assert!(text.ends_with(
            "Steps left this turn: 399. Finish the most important work first, then call end_turn with the final message."
        ));
    }

    #[test]
    fn nudges_name_the_half_done_files() {
        let diff = |path: &str| DiffInfo {
            path: path.to_string(),
            diff: String::new(),
            added: 1,
            removed: 0,
            before: String::new(),
            after: String::new(),
        };
        let first = editor_nudge(1, &[], None, false);
        assert!(first.contains("THIS SAME message"));
        assert!(!first.contains("Your last reply had no tool call"));
        let again = editor_nudge(2, &[diff("a.blade.php"), diff("b.blade.php")], None, false);
        assert!(again.contains("Your last reply had no tool call"));
        assert!(again.contains("You already changed 2 files"));
        assert!(again.contains("a.blade.php"));
    }

    #[test]
    fn old_tool_results_are_trimmed_but_the_newest_stay_whole() {
        let mut messages = vec![ChatMessage::system("s"), ChatMessage::user("u")];
        for index in 0..14 {
            messages.push(ChatMessage::tool_result(
                &format!("call-{index}"),
                "read_file",
                format!("result {index} {}", "x".repeat(600)),
            ));
        }
        prune_old_tool_outputs(&mut messages);
        let tools: Vec<&ChatMessage> = messages.iter().filter(|m| m.role == "tool").collect();
        for (index, message) in tools.iter().enumerate() {
            let content = message.content.as_deref().unwrap_or("");
            if index < 4 {
                assert!(content.ends_with(TRIMMED_OUTPUT_MARK), "tool {index}");
                assert!(content.chars().count() < 400);
            } else {
                assert!(content.chars().count() > 600, "tool {index}");
                assert!(!content.contains("trimmed"));
            }
        }
        let snapshot: Vec<String> = tools
            .iter()
            .map(|message| message.content.clone().unwrap_or_default())
            .collect();
        prune_old_tool_outputs(&mut messages);
        let again: Vec<String> = messages
            .iter()
            .filter(|message| message.role == "tool")
            .map(|message| message.content.clone().unwrap_or_default())
            .collect();
        assert_eq!(snapshot, again);
    }

    #[test]
    fn a_menu_nudge_names_the_option_and_hides_the_menu() {
        let menu = "**A)** Reskin only\n**B)** Reskin plus a new home page\n\nWhich one?";
        assert!(asks_user_to_choose(menu));
        assert!(!asks_user_to_choose("Built it and ran the tests. All green."));
        assert!(!asks_user_to_choose("A single option: A) the default."));
        assert!(asks_user_to_choose("Should I wire the contact form to a service?"));
        // Menu options written as a markdown list ("- **A)** …").
        assert!(asks_user_to_choose("Pick a scope:\n- **A)** Full\n- **B)** Partial\n- **C)** Later."));
        assert_eq!(
            pick_recommended("- **A)** Full\n- **B)** Partial\n- **C)** Later."),
            Some("A".to_string())
        );
        // The 0.9.2 miss: a question inside the last lines, then a closing
        // sentence, so the text does not end in "?".
        assert!(asks_user_to_choose(
            "is it the palette itself you don't like (charcoal + red), or is it the layout \
that feels weak? If you tell me which, the next change will be one you can actually see.\""
        ));
        let nudge = editor_nudge(1, &[], pick_recommended(menu).as_deref(), true);
        assert!(nudge.contains("hidden from the chat"));
        assert!(nudge.contains("go with option A yourself"));
        assert!(!nudge.contains("pick the obvious default"));
        // A question with no menu options: the nudge still says the question
        // is hidden and that the model decides it.
        let question = editor_nudge(1, &[], None, true);
        assert!(question.contains("ended with a question for the user"));
        assert!(!question.contains("pick the obvious default"));
    }

    #[test]
    fn picks_the_option_the_model_recommends() {
        assert_eq!(
            pick_recommended("**A)** Stop\n**B)** Go on\n\nI'd take **A** — simplest."),
            Some("A".to_string())
        );
        assert_eq!(
            pick_recommended("Two ways:\n**B)** Rebuild it\n**C)** Patch it"),
            Some("B".to_string())
        );
        assert_eq!(pick_recommended("No options here."), None);
    }

    #[test]
    fn a_review_names_whether_it_needs_a_fix() {
        assert!(!review_needs_fix("Looks good — small and correct."));
        assert!(!review_needs_fix("The change is good. No problems found."));
        assert!(review_needs_fix("Not shippable in this state — the CTA is dead on four pages."));
        assert!(review_needs_fix("Problems, most important first:\n1. app.js is missing."));
        assert!(review_needs_fix("Met in substance. Issues, most important first: booked days carry aria-disabled."));
    }

    #[test]
    fn recovery_messages_match_the_failure() {
        assert!(recovery_message(llm_client::RECOVERY_REASONING_ONLY).contains("reasoning"));
        assert!(recovery_message(llm_client::RECOVERY_OUTPUT_LIMIT).contains("output token limit"));
        assert!(recovery_message("other").contains("completion signal"));
        assert!(recovery_give_up(llm_client::RECOVERY_REASONING_ONLY).contains("kept ending"));
        assert!(recovery_give_up("other").contains("could not confirm"));
    }

    #[test]
    fn compaction_prompt_keeps_freebuffs_sections() {
        for heading in [
            "## Objective",
            "## Requirements",
            "## Decisions",
            "## Work State",
            "### Completed",
            "### Active",
            "### Blocked",
            "## Next Move",
            "## Relevant Files",
            "## Important Context",
            "## Latest Exchange",
        ] {
            assert!(COMPACT_SUMMARY_PROMPT.contains(heading), "missing {heading}");
        }
    }

    #[test]
    fn open_todos_pull_the_editor_back_to_work() {
        let todos = parse_todos(&json!({
            "todos": [
                { "task": "Write models", "status": "done" },
                { "task": "Write controllers", "status": "in_progress" },
                { "task": "Wire routes", "status": "pending" }
            ]
        }));
        assert_eq!(todos.len(), 3);
        assert_eq!(open_todo_count(&todos), 2);
        assert!(todo_should_nudge(&todos, 0, None));
        let key = todos_key(&todos);
        assert!(!todo_should_nudge(&todos, 1, Some(&key)));
        assert!(!todo_should_nudge(&todos, 3, None));
        let message = todo_nudge_message(&todos);
        assert!(message.contains("2 unfinished items"));
        assert!(message.contains("\"Write controllers\""));
        assert!(message.contains("\"Wire routes\""));

        let finished = parse_todos(&json!({
            "todos": [
                { "task": "Write models", "status": "done" },
                { "task": "Wire routes", "status": "completed" }
            ]
        }));
        assert!(!todo_should_nudge(&finished, 0, None));
        let none_done = parse_todos(&json!({ "todos": [{ "task": "a", "status": "pending" }] }));
        assert!(!todo_should_nudge(&none_done, 0, None));
    }

    #[test]
    fn end_call_takes_the_message_or_the_plan() {
        assert_eq!(end_call_text(&json!({ "message": " Done. " })), "Done.");
        assert_eq!(end_call_text(&json!({ "plan": "1. Change X" })), "1. Change X");
        assert_eq!(end_call_text(&json!({})), "");
        assert_eq!(end_call_text(&json!("plain text")), "");
        assert_eq!(end_call_text(&json!({ "__raw": " plain " })), "plain");
        assert_eq!(end_call_text(&json!({ "final_message": "Done." })), "Done.");
    }

    #[test]
    fn a_question_answer_becomes_a_tool_result() {
        let answer = json!({
            "skipped": false,
            "answers": [
                { "question": "Which city?", "answers": ["Pune"] },
                { "question": "Which pages?", "answers": ["Home", "Contact"] }
            ]
        });
        let text = question_answer_text(&answer);
        assert!(text.starts_with("The user answered:"));
        assert!(text.contains("- Which city? -> Pune"));
        assert!(text.contains("- Which pages? -> Home, Contact"));
        let skipped = question_answer_text(&json!({ "skipped": true }));
        assert!(skipped.contains("skipped"));
    }
}
