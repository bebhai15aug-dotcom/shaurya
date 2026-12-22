# Shaurya

A fast, local-first AI coding workspace for macOS with a 2026-grade interface and
multi-provider model support.

- **App name:** Shaurya
- **Developer:** Shaurya Sharma
- **Bundle ID:** `com.shauryasharma.shaurya`
- **Copyright:** Copyright © 2026 Shaurya Sharma

Shaurya is a single-user desktop app. There is no login, no billing, no ads and no cloud
account. The agent runs in Rust on your own API keys, and it reads and edits only the
project folder you choose. See [`docs/design.md`](docs/design.md) for the interface
reference study and design rules.

**Download:** [Shaurya.dmg](https://github.com/bebhai15aug-dotcom/shaurya/releases/latest/download/Shaurya.dmg) — the app checks for updates from the latest GitHub release each time it starts.

---

## Requirements

| Tool | Version | Check |
| --- | --- | --- |
| macOS | 11.0 or newer | Apple menu → About This Mac |
| Xcode Command Line Tools | current | `xcode-select -p` |
| Node.js | 18 or newer | `node -v` |
| npm | 9 or newer | `npm -v` |
| Rust | 1.77 or newer | `rustc --version` |
| Git | current (for worktrees) | `git --version` |

If Xcode Command Line Tools are missing:

```bash
xcode-select --install
```

### Install Rust (if `rustc` is missing)

```bash
curl --proto '=https' --tlsv1.2 -sSf https://sh.rustup.rs | sh -s -- -y
source "$HOME/.cargo/env"
rustc --version
```

### Install project dependencies

```bash
cd Shaurya
npm install
```

---

## Run in development

```bash
npm run tauri dev
```

This starts Vite on `127.0.0.1:1420` and opens the Shaurya window. Rust changes rebuild
automatically.

---

## Build the standalone app and `.dmg`

```bash
npm run tauri build
```

Outputs:

```
src-tauri/target/release/bundle/macos/Shaurya.app
src-tauri/target/release/bundle/dmg/Shaurya_0.1.0_aarch64.dmg
```

The DMG name includes the CPU target. On an Intel Mac it is `x86_64`.

The app is unsigned. macOS may block the first launch. To clear the download quarantine
flag:

```bash
xattr -dr com.apple.quarantine /Applications/Shaurya.app
```

---

## First run

1. Click **Open project** and choose a folder.
2. Click the **Settings** icon in the title bar.
3. Enter an API key for **SandBase AI** (the default), or add any provider from the
   preset row. Choose the provider you want with its radio button.
4. Click **Save**, then type a request in the composer.

The composer shows the active model name only. Click that pill to switch model at
any time; the next turn uses the new one. Each provider has a **Model name** field in
Settings. A custom name is used as the label in the model menu. Leave it empty to
show the model ID.

### Provider presets

Keys are required unless noted. The default model can be changed in Settings, and a
provider can use any model ID its endpoint accepts.

| Provider | Protocol | Base URL | Default model |
| --- | --- | --- | --- |
| SandBase AI | OpenAI-compatible | `https://api.sandbase.ai/v1` | `deepseek/deepseek-v4.1-flash:free` |
| APInex | OpenAI-compatible | `https://api.apinex.bond/v1` | `free/deepseek-v4.1-flash` |
| OpenAI | OpenAI-compatible | `https://api.openai.com/v1` | `gpt-4.1-mini` |
| Anthropic | Native Anthropic `/messages` | `https://api.anthropic.com/v1` | `claude-sonnet-4-5` |
| Google Gemini | OpenAI-compatible endpoint | `https://generativelanguage.googleapis.com/v1beta/openai` | `gemini-2.5-flash` |
| OpenRouter | OpenAI-compatible | `https://openrouter.ai/api/v1` | `openrouter/auto` |
| Groq | OpenAI-compatible | `https://api.groq.com/openai/v1` | `llama-3.3-70b-versatile` |
| Ollama (local) | OpenAI-compatible | `http://localhost:11434/v1` | `llama3.2` (no key) |
| Custom | OpenAI-compatible | your URL | your model ID |

For Anthropic, use the native **Anthropic** protocol. Every other provider uses the
OpenAI chat-completions protocol. "Custom" accepts any OpenAI-compatible server: a
proxy, LM Studio, vLLM, a self-hosted gateway or a remote endpoint.

### Provider order and failover

The active provider is tried first. If it fails with HTTP 429, a 5xx or a network
error, Shaurya retries, then moves to the next ready provider in Settings order. A
notice appears in the chat and the status bar counts the failovers. Providers without
a key (except localhost) are skipped.

### Where local data is stored

```
~/Library/Application Support/com.shauryasharma.shaurya/
├── settings.json          # providers, keys, active provider, temperature (mode 0600)
├── sessions/              # one JSON file per saved chat session
└── worktrees/             # Git worktrees made by isolated sessions
```

Old `settings.json` files that only have a primary and fallback endpoint are migrated
into the provider list on first load. Keys are never hardcoded, never bundled into the
release binary and never written into your project.

---

## The workspace

The window is one surface with three zones:

1. **Unified title bar** — macOS traffic lights, the project folder, the Git branch,
   one tab per agent session, and toggles for the files panel, editor, terminal and
   settings.
2. **Left rail** — switch between **Explorer** (file tree with type icons, indent
   guides and a file filter) and **Sessions** (saved sessions with time, provider and
   token count).
3. **Centre stage** — a centred chat column (`820px`), the CodeMirror editor or a
   side-by-side diff. The composer sits at the bottom of the stage. The terminal is a
   tab in the right panel, so the chat stays visible beside it.

### Session tabs

Click **+** in the title bar to start another agent session. Each tab has its own chat,
files, running state, provider and root folder. Tabs can run at the same time.

### Isolated Git worktrees

Each session has an **Isolate session** button. When you use it, Shaurya runs:

```bash
git worktree add -b shaurya/<session>-<id> <app-data>/worktrees/<repo>-<session>-<id> <current-branch>
```

The agent then works only in that worktree, so two parallel sessions do not overwrite
each other.

- **Merge to main** commits the worktree changes and merges the branch into the main
  repository. If the merge conflicts, Shaurya aborts the merge and reports the Git error.
- **Discard** removes the worktree. Unmerged changes are lost, so Shaurya asks first.
- Closing a tab with a worktree asks before it removes the worktree.

Git is required for this feature. Without a Git repository the button is disabled.

### Chat, tools and diffs

- Your prompt appears as a right-aligned bubble. Agent text streams into a readable
  content column with Markdown formatting.
- Context Finder and Planner steps collapse into slim status rows.
- Every tool call is a one-line pill with a result icon and target path. Click it to see
  arguments and output; raw JSON is never in the default flow.
- A file edit shows a compact diff card and opens the full side-by-side CodeMirror merge
  view. Use **Accept** to keep it, **Reject** to restore that file, or **Undo turn** to
  restore every file from the turn.
- The footer of each turn shows the token count, plus **Undo turn**
  when the turn changed files.

### Files and editor

- Click any file in Explorer to open a tab in the editor. Multiple files can stay open.
- The editor is CodeMirror 6 with syntax highlighting, search, history and `⌘S` save.
- The breadcrumb toolbar shows the folder, file name and language. **Save** appears only
  when the buffer differs from disk.
- Diffs opened from the chat are separate tabs with Accept / Reject / Undo in the
  toolbar.

### Real terminal

The **Terminal** tab in the right panel is a real PTY, not a log viewer. Open it with
`Ctrl+``, the terminal button in the title bar, or the tab itself.

- **+** starts a new `zsh` login shell in the active session's folder (main folder or
  worktree).
- Full ANSI colour, interactive programs, `vim`, `npm run dev`, `git` and Ctrl-C work.
- Each shell tab keeps its session while you switch agent tabs or panel tabs.
- The **Agent output** tab shows the output of commands that the agent runs through its
  `run_terminal_command` tool.

### @ context and slash commands

In the composer:

- Type `@` to attach a file, a folder or `@terminal` (the last agent terminal output).
  Attached paths appear as removable chips and are added to the prompt when you send it.
- Type `/` for commands:
  - `/init` — ask the agent to write `SHAURYA.md` with project rules.
  - `/review` — review the current working tree diff without editing files.
  - `/fix` — find the cause of a failure and make the smallest fix.
  - `/test` — run the project tests and fix caused failures.
  - `/compact` — replace the older turns with a short recap and keep the newest two.
  - `/goal` — set a definition of done that is added to every message in the chat.
  - `/skills` — turn a skill on or off for this chat.
  - `/mcp` — show the MCP servers and the tools they give the agent.
  - `/hooks` — show the hooks that run around a tool call.
  - `/clear` — clear this chat tab.
  - `/undo` — restore files from the last turn.
  - `/redo` — put back the files from the last undo.

`Enter` sends, `Shift+Enter` adds a line.

### Skills, MCP and hooks

These three add-ons are set up with files, not with screens in the app. Open their
window with `/skills`, `/mcp` or `/hooks` in the composer.

**Skills** are folders with a `SKILL.md` file:

```
~/.agents/skills/<name>/SKILL.md      # for every project
<project>/.agents/skills/<name>/SKILL.md   # for this project
```

A skill starts with an optional block, then the instructions:

```markdown
---
name: Testing
description: Write a failing test before a fix.
---
Read the failing test first, then make the smallest correct change.
```

A skill that is on for a chat is added to every message in that chat. Project skills
come before global skills with the same folder name.

**MCP servers** come from `~/.agents/mcp.json` and `<project>/.mcp.json`:

```json
{
  "mcpServers": {
    "github": {
      "command": "npx",
      "args": ["-y", "@modelcontextprotocol/server-github"],
      "env": { "GITHUB_TOKEN": "…" }
    }
  }
}
```

Shaurya starts each server with the stdio transport, lists its tools, and gives them to
the agent as `mcp__<server>__<tool>`. A server that fails shows its error and does not
stop the others. Each call starts the server, so a slow server is cut off after 20
seconds.

**Hooks** come from `<project>/.shaurya/hooks.json`, `<project>/hooks.json` or
`~/.agents/hooks.json`:

```json
{
  "hooks": {
    "before_tool": ["test -f package.json || exit 1"],
    "after_tool": ["npm run lint --silent"],
    "turn_end": ["say done"]
  }
}
```

Hooks run with `/bin/zsh -lc` in the project folder. They get `SHAURYA_EVENT`,
`SHAURYA_TOOL` and `SHAURYA_TOOL_ARGS`. A `before_tool` hook that exits with a code
other than 0 stops the tool, so a hook works as a guard. An `after_tool` or `turn_end`
hook only reports in the chat.

### Artifacts and subagents

- `create_artifact` writes a file into `shaurya-artifacts/` and shows a card in the
  chat. **Open** reads it in the Files panel. Markdown shows a preview in the card.
- `spawn_subagent` gives a small read-only task to a fresh run. The subagent can list,
  read and search only. Its steps show in the chat with a **Subagent** label, and it
  returns a short report to the main run.

### Shortcuts

`⌘K` searches chats and files, `⌘B` shows the chats panel, `⌘⌥B` shows the right panel
and `Ctrl+`` opens the Terminal tab. Change them in Settings → Shortcuts: click the
pencil, then press the new keys. The choice is stored on this Mac.

### Updates

Shaurya has no update server. In Settings → Updates, set a JSON URL and press **Check
now**. The file needs `version`, `notes` and `url`:

```json
{ "version": "0.2.0", "notes": "Adds artifacts.", "url": "https://example.com/Shaurya_0.2.0.dmg" }
```

Shaurya compares that version with the build you have and shows the result. A new
version installs by hand from its DMG.

### Project rules

At the start of a turn, Shaurya reads `SHAURYA.md` from the project root, or `AGENTS.md`
if `SHAURYA.md` does not exist. The rules go into the planner, editor and reviewer
prompts. Keep the file short and specific.

### History

Every session with at least one turn is saved as JSON inside `sessions/`. Open
**Sessions** on the left rail:

- Open a past session to resume it in a new tab.
- Sessions store messages, tool calls, diffs, provider, model and token counts.
- Delete a session from its row.

Sessions are per project. Open the project folder before you open its sessions.

### Status bar

The bottom bar shows:

- Current Git branch and a dot when the working tree is dirty, plus the session root.
- Tokens used in the last turn.
- The active provider, its model, and a failover badge when one was needed.
- A quick temperature switcher (0, 0.2, 0.5, 0.8, 1).

Changes save immediately and apply to the next turn.

---

## How the agent works

The Rust backend keeps the agent logic and prompts compiled:

0. **Router** — one short call decides if the message needs the project. A greeting
   or a general question gets a direct answer with no tools. Anything else runs the
   pipeline below.
1. **Context Finder** — reads and searches the project. It cannot change files.
2. **Planner** — writes a short numbered plan.
3. **Code Editor** — runs the tool loop and streams text and tool calls.
4. **Diff Reviewer** — reads the turn's diffs and gives brief critical feedback.

Parallel sessions each run their own pipeline with their own root folder.

The Editor has a read-only **plan mode** (the Plan toggle): it reads and plans,
then calls `exit_plan` with the plan in markdown. The chat shows the plan with
an **Approve & build** button; approving switches the tab back to build mode
and starts the same request again. A question from the Editor uses `ask_user`:
the card offers the options (a "(Recommended)" option is tagged), a free-text
box and Skip, and the answer goes back in the same turn.

### Tools

| Tool | Purpose |
| --- | --- |
| `list_files` | List files in the project |
| `read_file` | Read a file with line numbers, or attach an image file |
| `read_files` | Read several files in one call; images are attached for a model that can see them |
| `search_code` | Find text or a regex, with path and line |
| `glob` | Find paths by name pattern |
| `list_directory` | List one folder |
| `edit_file` | Replace an exact string and return a unified diff |
| `write_file` | Create a file or rewrite a small file |
| `run_terminal_command` | Run one shell command (`SYNC` or `BACKGROUND`) in the project folder |
| `write_todos` | Record a short to-do list for a multi-step task |
| `read_tool_output` | Read more lines of a long tool result |
| `browser_read` | Read the text of a web page a person sees (headless Chrome) |
| `browser_screenshot` | Screenshot a web page; the PNG shows in the chat |
| `ask_user` | Ask the user a question in the same turn and wait for the answer |
| `spawn_subagent` | Give a read-only task to a fresh subagent and get a short report |
| `create_artifact` | Write a report, chart or page to `shaurya-artifacts/` |

A turn keeps its context: when a turn reaches 80 % of the model's window the
older steps are replaced by a structured summary — Objective, Requirements,
Decisions, Work State (Completed / Active / Blocked), Next Move, Relevant
Files, Important Context, Latest Exchange — and the newest steps stay word for
word. On a small project (40 files or fewer) the Context Finder step is
skipped, and the Diff Reviewer runs only when files changed. The Planner may
read files with the read-only tools before it writes the plan. The Editor has
400 steps (the subagent 100); the request shows how many steps are left and
the line is refreshed every step. Project rules are read from `SHAURYA.md`,
`AGENTS.md`, `CLAUDE.md` or `.knowledge.md` in the project folder. If the
Editor stops with open to-dos left (after finishing at least one), it is
nudged up to three times to continue, until the list stops changing.

Thinking text from reasoning models is kept, sent back with the next step, and
shown in a collapsible Thinking block under the reply. `<think>` blocks, raw
DSML tool calls (some gateways send them as text, also with zero-width spaces
inside the tags) and `freepi_*` notes are handled: the tool call runs, the note
is shown as a plan. The turn ends when the Editor calls `end_turn` with the
final message. When it stops without a tool call and its reply asks a question,
offers options (A, B, C) or only announces the next step, it is nudged (up to
six times) to pick the obvious default and keep going, or to call `end_turn`.
The nudge names the files already changed in the turn, and after a text-only
reply it says the tool calls must be in the same message.
Small decisions — a local admin login, the default panel setup, placeholder
data, file names — are the editor's to make; `ask_user` is for what only the
user knows. A reply that ends after reasoning only, hits the output limit, or
loses its stream is continued with a recovery message (up to three in a row)
before the turn gives up. An ad paragraph a gateway added — `**Sponsored:** …`,
`**Sponsored — …**`, `**[Sponsored] …**`, `**Sponsored Suggestion …**` — is
taken out of the reply and shown in its own banner under the message. An empty
reply or the gateway's canned "I could not produce a reply" text is retried up
to two times — to the next provider with the same model when there is one —
instead of ending the turn. When nudges run out and the reply is still an
A/B/C menu, the option the model itself recommends is picked and it gets one
more round. When the Reviewer names problems, the Editor gets one fix pass
before the turn ends. A project without a git repo gets `git init` and a
commit of the turn. Each turn's history line carries notes: the files changed
and the review, so the next turn starts knowing what was done. In the chat, a
file's diff stays folded behind View / Open, so the conversation stays text; a
screenshot from `browser_screenshot` shows as an image.

The Checks part of the editor prompt asks for the smallest relevant check and
says not to add tests, test scripts, screenshots or click-throughs for a
routine change unless the user or the project asks. For web pages the agent
uses `browser_read` and `browser_screenshot` instead of writing Chrome or
puppeteer scripts, and scratch files go under `.shaurya/`.

A small model catalog (`src-tauri/src/model_catalog.rs`) sets per model: the
context window, the output limit, the compaction share, whether it can see
images, whether it is a reasoning model (no temperature, thinking replayed),
whether it takes `reasoning_effort`, and whether the batching guidance is
added (DeepSeek flash). Read-only tool calls in one response run up to 8 at a
time and their results stay in call order. Tool-call arguments cut off
mid-stream are repaired (open string closed, trailing commas and dangling keys
dropped, brackets balanced) before falling back to `__raw`.

Settings → General has a Reasoning effort choice (Auto, Low, Medium, High). It
is sent to OpenAI reasoning models (o-series, GPT-5 and later) and OpenRouter.
Anthropic requests mark the system prompt, the last tool and the newest
message for prompt caching.

All paths are checked against the project root. The agent cannot touch files outside it.

---

## Project layout

```
Shaurya/
├── docs/
│   └── design.md             # reference study, tokens and UI rules
├── src/
│   ├── App.tsx               # shell, events, sessions, worktrees, terminals
│   ├── components/
│   │   ├── Header.tsx        # unified title bar, session tabs, panel toggles
│   │   ├── Sidebar.tsx       # 50px rail, Explorer and Sessions
│   │   ├── SessionBar.tsx    # branch, isolate, merge, discard
│   │   ├── WorkspaceTabs.tsx # Agent and open-file tabs
│   │   ├── ChatPane.tsx      # chat, tool pills, composer, model menu
│   │   ├── SettingsModal.tsx # provider cards, presets, generation
│   │   ├── EditorArea.tsx    # editor and diff toolbars
│   │   ├── CodeEditor.tsx    # CodeMirror 6
│   │   ├── DiffViewer.tsx    # side-by-side merge view
│   │   ├── TerminalPanel.tsx # terminal panel tab, xterm.js shells, agent output
│   │   ├── StatusBar.tsx
│   │   └── Brand.tsx
│   ├── lib/                  # providers, editor theme, languages, formatting
│   └── types.ts
└── src-tauri/
    ├── tauri.conf.json
    ├── capabilities/default.json
    └── src/
        ├── config.rs         # providers, migration, local settings
        ├── llm_client.rs     # OpenAI-compatible + Anthropic streaming, retries
        ├── tools.rs          # workspace tools, diffs, undo journal
        ├── git.rs            # worktrees, merge, branch info
        ├── pty.rs            # portable-pty sessions for zsh
        ├── sessions.rs       # JSON session store
        ├── orchestrator.rs   # four-step pipeline and Tauri events
        ├── prompts/          # compiled specialist prompts
        ├── lib.rs            # app state and commands
        └── main.rs
```

### Main dependencies

- Rust: `tauri`, `reqwest`, `portable-pty`, `similar`, `walkdir`, `base64`, `serde`.
- Frontend: React, TypeScript, Tailwind CSS, `lucide-react`, CodeMirror 6
  (`@codemirror/merge`), `@xterm/xterm`.

---

## Troubleshooting

**`rustc: command not found`** — install Rust above, then open a new terminal.

**"No provider is ready"** — open Settings and add a key, or use Ollama on localhost.

**HTTP 401** — the key is wrong for that provider. Check the key, base URL and protocol
together. Anthropic must use the Anthropic protocol; most other services use
OpenAI-compatible.

**HTTP 429** — the free tier is rate limited. Wait a minute, switch provider in the
composer, or add a key with more quota.

**Anthropic returns 404** — the base URL should be `https://api.anthropic.com/v1` (no
`/messages` suffix; Shaurya adds it), and the protocol must be Anthropic.

**Ollama is skipped** — run `ollama serve`, pull the model shown in Settings
(`ollama pull llama3.2`), and keep the base URL at `http://localhost:11434/v1`.

**“The model returned an empty response”** — check the model name in Settings. Some
gateways require a provider prefix such as `openai/gpt-4.1-mini`.

**Input is truncated by the model** — raise the model's output limit at the provider, or
choose a model with a larger context window.

**Worktree button is disabled** — the project folder is not a Git repository. Run
`git init` in the project first.

**Merge stopped** — the main branch has conflicting changes. Shaurya aborts the merge.
Commit or stash the main branch, then merge again.

**The terminal shows “process exited”** — the shell ended (for example after `exit`).
Close the tab and press **+** for a new shell.

**`run_terminal_command` says “Operation not permitted”** — macOS is blocking
Shaurya's shell from the project folder (often a folder in Desktop or Documents).
Open System Settings → Privacy & Security → Full Disk Access, add `Shaurya.app`,
then restart Shaurya. Commands run with a repaired `PATH` and `/bin/zsh -c`, so
the user's `.zprofile` (for example `brew shellenv`) is not sourced on each call.

**History does not open a session** — open that session's project folder first. Sessions
belong to one project.

**Port 1420 is in use** — stop the other process, then run `npm run tauri dev` again.
