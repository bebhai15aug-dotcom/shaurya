# Harness handoff — 22 Dec 2026

This note records the P0/P1/P2 harness work done in the FreeMilk chat
`E264E67F-2224-41DF-B354-303960A01CDD`. A new chat inside the Shaurya project
can read this file and continue from here.

## Why the harness changed

Freebuff (Buffy) and Shaurya were running the same DeepSeek flash family, but
Shaurya felt dumber. The causes found:

1. The default active provider (Free PI AI, `https://inference.freepi.ai/v1`) is
   an ad-supported gateway. It injects a `**Sponsored:** …` block with
   "pick one or skip", and sometimes sends raw DeepSeek text in `content`
   (`<think>…</think>` plus `<｜｜DSML｜ invoke name="freepi_plan">…`). Shaurya
   showed that text and stopped the Editor (no `tool_calls`), so 5 of 6 runs in
   the photobooth session changed 0 files.
2. Step limit 24 model round-trips (Freebuff: 600). Context Finder 4 rounds,
   subagent 8.
3. The Editor prompt had no file tree, git status, turn-ending rule, batching
   rule, checks rule or todos.
4. Every turn ran triage → context finder → planner → editor → reviewer as
   separate conversations; the planner and reviewer had no tools.
5. No reasoning-model handling: `reasoning_content` was dropped, never sent
   back; fixed `max_tokens: 8192`; `temperature` always sent.
6. `run_terminal_command` hit `Operation not permitted` on Desktop folders, and
   `/bin/zsh -lc` printed a Homebrew error on every call.
7. Tool set was thin (no multi-read, glob, list_directory, todo, read more of a
   long output, background commands) and output was clipped at 24k chars.

## What changed (all on disk, uncommitted)

- `src-tauri/src/llm_client.rs`
  - `ChatMessage.reasoning`; captures `reasoning_content` / `reasoning` /
    Anthropic `thinking` deltas and blocks.
  - `ContentFilter`: strips `<think>…</think>` from visible text, keeps it as
    reasoning; captures raw DSML tool-call blocks.
  - `parse_dsml_calls`: turns `invoke name="X">…</X>` text into real tool calls
    when the provider sent no `tool_calls`. `without_dsml` removes the markup
    before reasoning is replayed.
  - Sends `reasoning_content` back for DeepSeek providers (not OpenRouter/Groq),
    backfills `""` on assistant tool-call messages after the last user turn.
  - Failover only to providers with the same model (`same_model`).
  - `sends_temperature` (drops it for `reasoner` / `thinking` models),
    `uses_max_completion_tokens` (o-series, gpt-5+), `max_output_tokens`
    (8192 default, 16384 for Claude/Gemini/gpt-4.1+), `strip_unicode_patterns`,
    retry once without reasoning fields on 400/422 (`mentions_reasoning`).
  - Tests: think stripping, DSML parsing, reasoning replay, same_model, schema
    stripping.
- `src-tauri/src/tools.rs`
  - `ToolOutputs` store + `read_tool_output`; `MAX_TOOL_OUTPUT` 60k.
  - New tools: `read_files`, `glob`, `list_directory`, `read_tool_output`,
    `write_todos`; `run_terminal_command` takes `process_type` (`SYNC` /
    `BACKGROUND`, log file under `$TMPDIR/shaurya-jobs/`).
  - `run_command` uses `/bin/zsh -c` with a repaired `PATH` (`shell_path()`)
    instead of `-lc`; adds a Full Disk Access hint when the output contains
    `Operation not permitted`.
  - `edit_file`: falls back to `fuzzy_replace` (same lines, trailing spaces
    ignored, single match only).
  - `tree_text` and `count_files` for prompts.
  - Tests: glob matching, fuzzy replace, output store.
- `src-tauri/src/git.rs`: `status_text` (branch + changed files for prompts).
- `src-tauri/src/orchestrator.rs`
  - `MAX_EDITOR_STEPS` 160, `MAX_SUBAGENT_STEPS` 30,
    `MAX_CONTEXT_FINDER_ROUNDS` 8, `MAX_OUTPUT_IN_MESSAGE` 48k.
  - Context Finder skipped when the project has ≤ 40 files.
  - Diff Reviewer runs only when `editor.diffs` is not empty.
  - Editor and Planner prompts include the project file list; the Editor also
    gets the git status; `CLAUDE.md` / `claude.md` are read as project rules.
  - One nudge when the Editor stops with no tool call, no diffs yet, and a
    question or promise in its reply (`needs_push`).
  - In-run compaction (`context_chars`, `messages_chars`,
    `transcript_for_summary`, `compact_messages`) at 60% of the model window.
  - `freepi_*` tool calls are handled: `freepi_plan` shows as a Plan and returns
    "noted, continue"; long tool outputs are stored and a `read_tool_output` id
    is added to the message.
- `src-tauri/src/lib.rs`: `AppState.tool_outputs`.
- `src-tauri/src/prompts/editor.txt`: Messages (turn-ending rule, no needless
  questions, Sponsored/freepi notes are optional, todos), Work in batches,
  Checks, new tool list.
- `src/lib/format.ts`, `src/components/ChatPane.tsx`: labels and icons for the
  new tools.
- `README.md`: tools table, context notes, Full Disk Access troubleshooting.

## Verified

- `npx tsc --noEmit` passes.
- `cargo check --release --offline` passes.
- `cargo test --release --lib --offline`: 26 passed, 0 failed.

## Not done yet

- `npm run tauri build` was started and interrupted; `/Applications/Shaurya.app`
  and the bundle are still the old 0.4.0 build.
- No live run against FreePi or Freebuff since the change.
- Optional leftovers: Anthropic prompt caching, images in `read_files`, a
  `reasoning_effort` setting, showing reasoning in the UI, a FreePi preset with
  a note, bumping the version to 0.5.0.

## Next steps

1. Rebuild: `npm run tauri build` (or `node tools/release/build.mjs --notes "…"`),
   then copy `Shaurya.app` to `/Applications` and restart it.
2. Grant Full Disk Access: System Settings → Privacy & Security → Full Disk
   Access → add `/Applications/Shaurya.app` (needed for shell commands in
   Desktop folders). Restart Shaurya.
3. Smoke test in a test project with the Free PI AI provider:
   - a DSML/`freepi_plan` reply should still run as a tool call or a plan note
     and the Editor should keep working;
   - a task ending in a question should trigger the one nudge;
   - `run_terminal_command` should list the project folder (`ls .`).
4. Then test with the other provider (SandBase) for failover and reasoning
   replay.

## Reference paths (read-only)

- Previous chat history:
  `~/Library/Application Support/FreeMilk/PCChats/E264E67F-2224-41DF-B354-303960A01CDD/history.json`
- Shaurya app sessions (photobooth evidence):
  `~/Library/Application Support/com.shauryasharma.shaurya/sessions/thread-5d526168-12f8-4f28-b2d9-3345d546bf4e.json`
- Freebuff orchestrator bundle (comparison):
  `~/Library/Application Support/Freebuff/orchestrator-bundles/0.0.212-b2720.1/orchestrator.js`
