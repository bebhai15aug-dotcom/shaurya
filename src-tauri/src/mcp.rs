use anyhow::{anyhow, bail, Context, Result};
use serde::Serialize;
use serde_json::{json, Value};
use std::path::{Path, PathBuf};
use std::process::Stdio;
use std::time::Duration;
use tokio::io::{AsyncBufReadExt, AsyncWriteExt, BufReader, Lines};
use tokio::process::{Child, ChildStdin, ChildStdout, Command};

/// A slow server must not hold a chat turn forever.
const REQUEST_TIMEOUT: Duration = Duration::from_secs(20);

#[derive(Clone, Debug)]
pub struct ServerSpec {
    pub name: String,
    pub command: String,
    pub args: Vec<String>,
    pub env: Vec<(String, String)>,
    pub source: String,
}

#[derive(Clone, Serialize)]
pub struct McpToolInfo {
    pub name: String,
    pub description: String,
    pub input_schema: Value,
}

#[derive(Clone, Serialize)]
pub struct McpServerInfo {
    pub name: String,
    pub command: String,
    pub source: String,
    pub tools: Vec<McpToolInfo>,
    pub error: Option<String>,
}

/// One tool the agent can call, with the wire name it uses.
pub struct McpToolBinding {
    pub definition_name: String,
    pub server: ServerSpec,
    pub tool: String,
    pub definition: Value,
}

fn config_paths(root: &Path) -> Vec<(&'static str, PathBuf)> {
    let mut out = Vec::new();
    if let Some(home) = std::env::var_os("HOME") {
        out.push(("global", PathBuf::from(home).join(".agents/mcp.json")));
    }
    out.push(("project", root.join(".mcp.json")));
    out.push(("project", root.join(".shaurya/mcp.json")));
    out
}

fn read_specs(path: &Path, source: &str, out: &mut Vec<ServerSpec>) {
    let Ok(text) = std::fs::read_to_string(path) else {
        return;
    };
    let Ok(value) = serde_json::from_str::<Value>(&text) else {
        return;
    };
    let Some(map) = value.get("mcpServers").and_then(|item| item.as_object()) else {
        return;
    };
    for (name, entry) in map {
        let Some(command) = entry.get("command").and_then(|item| item.as_str()) else {
            continue;
        };
        if out.iter().any(|spec| &spec.name == name) {
            continue;
        }
        let args = entry
            .get("args")
            .and_then(|item| item.as_array())
            .map(|items| {
                items
                    .iter()
                    .filter_map(|item| item.as_str().map(str::to_string))
                    .collect()
            })
            .unwrap_or_default();
        let env = entry
            .get("env")
            .and_then(|item| item.as_object())
            .map(|items| {
                items
                    .iter()
                    .map(|(key, value)| {
                        (
                            key.clone(),
                            value.as_str().unwrap_or_default().to_string(),
                        )
                    })
                    .collect()
            })
            .unwrap_or_default();
        out.push(ServerSpec {
            name: name.clone(),
            command: command.to_string(),
            args,
            env,
            source: source.to_string(),
        });
    }
}

/// Global servers first, then project servers. A project server with the same
/// name replaces the global one.
pub fn servers(root: &Path) -> Vec<ServerSpec> {
    let mut out: Vec<ServerSpec> = Vec::new();
    for (source, path) in config_paths(root) {
        read_specs(&path, source, &mut out);
    }
    out
}

fn sanitize(value: &str) -> String {
    value
        .chars()
        .map(|character| {
            if character.is_ascii_alphanumeric() || character == '_' || character == '-' {
                character
            } else {
                '_'
            }
        })
        .collect()
}

/// The agent sees MCP tools as `mcp__<server>__<tool>`.
pub fn definition_name(server: &str, tool: &str) -> String {
    format!("mcp__{}__{}", sanitize(server), tool)
}

struct Session {
    child: Child,
    stdin: ChildStdin,
    lines: Lines<BufReader<ChildStdout>>,
    next_id: u64,
}

impl Session {
    async fn open(spec: &ServerSpec) -> Result<Self> {
        let mut command = Command::new(&spec.command);
        command
            .args(&spec.args)
            .envs(spec.env.iter().cloned())
            .stdin(Stdio::piped())
            .stdout(Stdio::piped())
            .stderr(Stdio::null());
        let mut child = command
            .spawn()
            .with_context(|| format!("Could not start the MCP server {}", spec.name))?;
        let stdin = child
            .stdin
            .take()
            .ok_or_else(|| anyhow!("The MCP server has no input pipe."))?;
        let stdout = child
            .stdout
            .take()
            .ok_or_else(|| anyhow!("The MCP server has no output pipe."))?;
        let mut session = Self {
            child,
            stdin,
            lines: BufReader::new(stdout).lines(),
            next_id: 0,
        };
        session
            .request(
                "initialize",
                json!({
                    "protocolVersion": "2024-11-05",
                    "capabilities": {},
                    "clientInfo": { "name": "Shaurya", "version": env!("CARGO_PKG_VERSION") }
                }),
            )
            .await?;
        session
            .notify("notifications/initialized", json!({}))
            .await?;
        Ok(session)
    }

    async fn write(&mut self, message: Value) -> Result<()> {
        let mut line = serde_json::to_string(&message)?;
        line.push('\n');
        self.stdin.write_all(line.as_bytes()).await?;
        self.stdin.flush().await?;
        Ok(())
    }

    async fn notify(&mut self, method: &str, params: Value) -> Result<()> {
        self.write(json!({ "jsonrpc": "2.0", "method": method, "params": params }))
            .await
    }

    async fn request(&mut self, method: &str, params: Value) -> Result<Value> {
        self.next_id += 1;
        let id = self.next_id;
        self.write(json!({
            "jsonrpc": "2.0",
            "id": id,
            "method": method,
            "params": params
        }))
        .await?;

        loop {
            let line = tokio::time::timeout(REQUEST_TIMEOUT, self.lines.next_line())
                .await
                .map_err(|_| anyhow!("The MCP server did not answer `{method}` in time."))?
                .context("The MCP server connection failed.")?;
            let Some(line) = line else {
                bail!("The MCP server closed the connection.");
            };
            let line = line.trim();
            if line.is_empty() {
                continue;
            }
            let Ok(value) = serde_json::from_str::<Value>(line) else {
                continue;
            };
            if value.get("id").and_then(|item| item.as_i64()) != Some(id as i64) {
                continue;
            }
            if let Some(error) = value.get("error") {
                let message = error
                    .get("message")
                    .and_then(|item| item.as_str())
                    .unwrap_or("unknown error");
                bail!("MCP error: {message}");
            }
            return Ok(value.get("result").cloned().unwrap_or(Value::Null));
        }
    }
}

impl Drop for Session {
    fn drop(&mut self) {
        let _ = self.child.start_kill();
    }
}

fn tools_from(result: &Value) -> Vec<McpToolInfo> {
    let mut out = Vec::new();
    for tool in result
        .get("tools")
        .and_then(|item| item.as_array())
        .cloned()
        .unwrap_or_default()
    {
        let name = tool
            .get("name")
            .and_then(|item| item.as_str())
            .unwrap_or_default()
            .to_string();
        if name.is_empty() {
            continue;
        }
        out.push(McpToolInfo {
            name,
            description: tool
                .get("description")
                .and_then(|item| item.as_str())
                .unwrap_or_default()
                .to_string(),
            input_schema: tool
                .get("inputSchema")
                .cloned()
                .unwrap_or_else(|| json!({ "type": "object", "properties": {} })),
        });
    }
    out
}

pub async fn list_tools(spec: &ServerSpec) -> Result<Vec<McpToolInfo>> {
    let mut session = Session::open(spec).await?;
    let result = session.request("tools/list", json!({})).await?;
    Ok(tools_from(&result))
}

pub async fn call_tool(spec: &ServerSpec, tool: &str, arguments: Value) -> Result<String> {
    let mut session = Session::open(spec).await?;
    let result = session
        .request(
            "tools/call",
            json!({ "name": tool, "arguments": arguments }),
        )
        .await?;

    let mut text = String::new();
    for item in result
        .get("content")
        .and_then(|value| value.as_array())
        .cloned()
        .unwrap_or_default()
    {
        match item.get("type").and_then(|value| value.as_str()) {
            Some("text") => {
                if let Some(body) = item.get("text").and_then(|value| value.as_str()) {
                    text.push_str(body);
                    text.push('\n');
                }
            }
            Some("image") => text.push_str("[image result]\n"),
            Some("resource") => text.push_str("[resource result]\n"),
            _ => {}
        }
    }
    if text.trim().is_empty() {
        text = result.to_string();
    }
    if result
        .get("isError")
        .and_then(|value| value.as_bool())
        .unwrap_or(false)
    {
        bail!("{}", text.trim());
    }
    Ok(text)
}

/// Connect to every configured server and read its tool list. The UI calls
/// this; a broken server shows its error and does not stop the others.
pub async fn inspect(root: &Path) -> Vec<McpServerInfo> {
    let mut out = Vec::new();
    for spec in servers(root).into_iter().take(8) {
        let info = match list_tools(&spec).await {
            Ok(tools) => McpServerInfo {
                name: spec.name.clone(),
                command: spec.command.clone(),
                source: spec.source.clone(),
                tools,
                error: None,
            },
            Err(error) => McpServerInfo {
                name: spec.name.clone(),
                command: spec.command.clone(),
                source: spec.source.clone(),
                tools: Vec::new(),
                error: Some(format!("{error:#}")),
            },
        };
        out.push(info);
    }
    out
}

/// Bind every MCP tool to the name the agent sees.
pub async fn catalog(root: &Path) -> Vec<McpToolBinding> {
    let mut out = Vec::new();
    for spec in servers(root).into_iter().take(8) {
        let Ok(tools) = list_tools(&spec).await else {
            continue;
        };
        for tool in tools {
            out.push(McpToolBinding {
                definition_name: definition_name(&spec.name, &tool.name),
                definition: json!({
                    "type": "function",
                    "function": {
                        "name": definition_name(&spec.name, &tool.name),
                        "description": format!(
                            "[MCP: {}] {}",
                            spec.name,
                            if tool.description.trim().is_empty() {
                                tool.name.clone()
                            } else {
                                tool.description.clone()
                            }
                        ),
                        "parameters": tool.input_schema
                    }
                }),
                server: spec.clone(),
                tool: tool.name,
            });
        }
    }
    out
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn builds_a_stable_tool_name() {
        assert_eq!(definition_name("my-server", "read_file"), "mcp__my-server__read_file");
        assert_eq!(definition_name("a b", "x.y"), "mcp__a_b__x.y");
    }
}
