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

## Status on 22 Dec, 07:20 (new chat `E615836E`)

- Git initialized (`main`, first commit `7be9cbd`); secrets and `tools/bin`
  are in `.gitignore`.
- Version bumped to 0.5.0 (`package.json`, `Cargo.toml`, `Cargo.lock`,
  `tauri.conf.json`).
- `node tools/release/build.mjs` succeeded (run with `unconfined`, the
  sandbox blocks FSEvents so `tauri build` fails with
  `FSEventStreamStart returned false`).
  Output: `src-tauri/target/release/bundle/update/` (Shaurya.app.tar.gz,
  .sig, latest.json, Shaurya_0.5.0_aarch64.dmg, Shaurya.dmg, upload.txt).
- `/Applications/Shaurya.app` replaced with 0.5.0, signature verified, and
  the app launched again.

## CRM test and fixes (same chat `E615836E`, 22 Dec ~08:30)

Ran Shaurya's real pipeline headless (new `src-tauri/examples/headless.rs`,
same settings/prompts/tools/orchestrator as the app):

    CARGO_NET_OFFLINE=true cargo build --release --example headless --offline \
      --features tauri/custom-protocol
    src-tauri/target/release/examples/headless <project-dir> "<prompt>"

The CRM prompt wrote a good plan, then `index.html` and `styles.css`, then the
Free PI AI gateway returned the canned text "I could not produce a reply for
this turn. Please send your message again." (streamed as the Editor's final
answer). The nudge did not fire because `diffs` was not empty, the Reviewer
ran on 2 of 3 files and said "Not shippable yet", and `app.js` was never
written. That is the "dumb" failure: the orchestration gave up after one bad
gateway reply.

Fixed in `src-tauri/src/llm_client.rs`:
- An empty reply, an empty-reply error, or the canned "could not produce a
  reply" text is retried up to 3 attempts (`no_real_reply`,
  `is_empty_reply_error`); a retry sends `ProviderSwitch` with from == to so
  the UI clears the streamed text and shows a notice.
- `ContentFilter` drops zero-width characters (U+200B/200C/200D/FEFF) before
  matching tags; handles the `</｜DSML｜ invoke>` close form and the
  `</｜DSML｜ calls>` wrapper; `parse_dsml_calls` turned the old raw DSML into
  visible text (session run 16).
- `parse_dsml_calls`/`dsml_arguments` read the DeepSeek
  `<｜DSML｜ parameter name="…">value</… parameter>` form into JSON arguments.
- The `**Sponsored:** …` paragraph a gateway adds to a reply is taken out of
  the visible text (`FilterMode::Sponsored`) and returned as
  `Completion.sponsored`.

In `src-tauri/src/orchestrator.rs`:
- `AgentEvent::Sponsored { run_id, text }` emitted in `run_chat` and
  `run_editor`; the ad is no longer replayed as model text.
- `needs_push` ignores `diffs` now (one nudge after any tool-less stop that
  asks a question or offers A/B/C options) and also spots option lists and
  "say a" tails; the reminder says to pick a choice, not ask.
- New `ask_user` tool (`tools.rs`), handled in `execute_tool` through
  `state.answers` (oneshot); emits `AgentEvent::Question { id, questions }`;
  new Tauri command `answer_question` (in `lib.rs`) returns the answer as the
  tool result, so the turn continues in the same message.
- `src/components/ChatPane.tsx`: Sponsored banner card and Question card
  (options, free text, Skip). `src/types.ts`, `src/App.tsx`,
  `src/lib/format.ts` updated. `src-tauri/src/prompts/editor.txt`: no A/B/C
  menus, do not mention the Sponsored ad, use ask_user when truly blocked.
- `src-tauri/src/lib.rs` modules are `pub` so the example can link the lib.

Checked: `npx tsc --noEmit`, `cargo test --release --lib --offline` (31
passed). Not yet re-tested against the live gateway (the Allow bar for
network/unconfined timed out — the user was away). Not rebuilt into the app
yet (`node tools/release/build.mjs` again, then copy to `/Applications`).

## Live CRM re-test and final state (same chat, 22 Dec ~12:45)

- A retry after an empty/canned reply now starts with the next provider that
  has the same model (`rotated_providers` / `next_provider_label`), so the
  free gateway (Free PI AI) failing does not end the turn; when Free PI AI
  keeps answering with the canned text, the work moves to SandBase AI and
  finishes. Seen live: `[provider] Free PI AI -> SandBase AI (No reply came
  back. Trying again.)` (SandBase sometimes streams truncated tool arguments;
  the model retried and recovered).
- `looks_like_an_announcement` catches short "next step" notes ("Now the app
  logic.", "Running the final checks now."), even after the Sponsored strip
  left newlines or the model's reply to the ad; `needs_push` now allows up to
  two nudges. The reminder tells the model to choose and continue.
- The streamed message text is trimmed after the ad paragraph is removed.
- Editor now prints `[editor] stop: nudges=0 needs_push=true …` and
  `[editor] nudge sent` to stderr (useful in headless runs).
- Last headless CRM run (12:35): built `index.html`, `styles.css`, `store.js`,
  `views.js`, `app.js` in one turn; the Editor asked "A) stop B) extras C)
  something wrong", the nudge fired, it replied "The work is complete. No
  further choices are needed from you.", ran `node --check` plus a Node smoke
  test, and wrote a final summary. Reviewer still comments (by design).
- `node tools/release/build.mjs` rebuilt the bundle; `/Applications/Shaurya.app`
  is 0.5.0 from that build (signature verified) and was relaunched.
- 32 lib tests pass. The `probe_tests` module was removed after the run.
  Changes after the first 0.5.0 commit are uncommitted.

## Final round: the rest of P1/P2 (same chat, 22 Dec ~15:25)

- `looks_like_an_announcement` now checks the last sentence too ("Shell and
  styles are in place. Now the app logic — …" was missed before).
- Planner has the read-only tools (no `write_todos`, `MAX_PLANNER_ROUNDS = 4`)
  and `planner.txt` says it may check the code first.
- Editor tells the model when only a few steps are left (≤ 15 steps, every 5).
- Project rules also read `.knowledge.md`.
- `reasoning_effort` setting (Auto / Low / Medium / High) in Settings → General
  (`config.rs`, `SettingsModal.tsx`); sent only to o-series / gpt-5+ / codex
  and OpenRouter (`sends_reasoning_effort`).
- Anthropic requests mark the system prompt, last tool and newest message with
  `cache_control: ephemeral` (prompt caching) and use `max_output_tokens`.
- `read_file` / `read_files` attach PNG/JPEG/GIF/WebP images (`ImagePart`,
  `ToolOutcome.images`, `model_takes_images`); a text-only model is told the
  image was not attached.
- Thinking text is streamed (`StreamSignal::Reasoning` → `AgentEvent::Reasoning`)
  and shown in a collapsible Thinking block in the chat.
- Free PI AI is a preset again (`providers.ts`) with an ad note in the provider
  card. History turns list changed files with `(+added -removed)` counts.
- Live check: 15:20 headless CRM run finished clean (`index.html`, `styles.css`,
  `app.js`, headless-Chrome checks, nudge after an A/B/C question, Reviewer:
  "Requirements are all met"), 255k tokens, no gateway errors. `cargo test`:
  35 passed. `node tools/release/build.mjs` rebuilt; `/Applications/Shaurya.app`
  is 0.5.0 from 15:26 and was relaunched.

## 0.6.0 — end_turn, fewer questions, quieter chat (22 Dec ~15:40)

- Real sessions (photobooth → Laravel + Filament) showed the Editor still
  ending almost every turn with an A/B/C menu ("Which Filament admin login?",
  "Seeded site first…?"). The keyword nudge missed `**A)**` (bold marks) and
  questions further than 360 chars from the end.
- New `end_turn` tool: the Editor finishes a turn by calling
  `end_turn { message }`. `run_editor` treats it as the end (the message
  becomes the final text when the reply has none).
- Nudges: up to 3, and `needs_push` strips markdown (`*`, `_`, `` ` ``), looks
  at the last 700 chars, and also catches "say the word", "unless you say",
  "I'd take / pick / go with", "should I", "do not want", "want me to",
  "please confirm". The reminder tells the model to call `end_turn`, picks
  the obvious default and says not to ask about small things.
- `editor.txt` rewritten: "The user dislikes being asked to confirm small
  things…" with examples (local admin login, default panel setup, placeholder
  data, file names, versions, colours); `ask_user` is described and only for
  what truly blocks; tools list now covers `ask_user`, `end_turn`,
  `spawn_subagent`, `create_artifact`.
- Chat: a file's diff now starts folded behind View / Open (`DiffBlock.tsx`),
  so edits show as a row with +added/−removed instead of code in the thread.
- Version bumped to 0.6.0 (`package.json`, `Cargo.toml`, `Cargo.lock`,
  `tauri.conf.json`); 35 tests pass; `tsc` clean.

## 0.6.1 — Phase 1 of next-plan (22 Dec ~16:30)

- Half-finished replies get a recovery message instead of ending the turn
  (`llm_client::stream_recovery` classifies `stream_interrupted`,
  `output_limit`, `reasoning_only`; `Completion.recovery`; `run_editor` sends
  `recovery_message` and gives up after `MAX_STREAM_RECOVERIES = 3` with
  `recovery_give_up`). Freebuff-style texts. The canned/empty retry + provider
  rotation stays for replies with no reasoning at all.
- Step budget 160 → 400, subagent 30 → 100. The editor request now carries
  "Steps left this turn: N" refreshed every step (`set_steps_left`), replacing
  the late reminder.
- `prompts/editor.txt`: Checks section now says to run the smallest check and
  not to add tests, test scripts, screenshots or click-throughs for a routine
  change unless asked; the step-budget line points at the request line.
- README updated; version 0.6.1; 38 tests pass.

## 0.7.0 — Phase 2 of next-plan (22 Dec ~17:00)

- Compaction: `COMPACT_SHARE` 60 → 80; `compact_messages` now uses
  `COMPACT_SUMMARY_PROMPT` (Freebuff's format: Objective / Requirements /
  Decisions / Work State · Completed · Active · Blocked / Next Move /
  Relevant Files / Important Context / Latest Exchange) and keeps up to
  12 000 chars of summary. The note becomes "# Summary of the earlier steps of
  this turn (compacted)".
- Todo follow-up nudge: `run_editor` records the latest `write_todos` list
  (`parse_todos`). On a tool-less stop with at least one done item and open
  items, it pushes `todo_nudge_message` (Freebuff's text) up to
  `MAX_TODO_NUDGES = 3`, stopping when the list did not change
  (`todo_should_nudge`).
- README and version 0.7.0; 40 tests pass.

## 0.7.1 — Phase 3 of next-plan: plan approve to build (22 Dec ~17:30)

- New `exit_plan` tool (read-only tools list) with `plan` markdown argument.
  In plan mode the Editor request says: "You are in plan mode: read only… call
  exit_plan with the full plan in markdown. Do not call end_turn; only
  exit_plan shows the plan for the user's approval."
- `run_editor` treats `exit_plan` (and `end_turn` while read_only) as the end
  of a plan turn: the text comes from `end_call_text` (`plan` or `message`),
  and `AgentEvent::ExitPlan { run_id, plan }` is emitted.
- Frontend: new `exit_plan` chat item shown as a "Plan for approval" card with
  an **Approve & build** button. `approvePlan` switches plan mode off for the
  tab, marks the card approved, and starts the same prompt again with
  `mode: ""` (queued if the tab is still running). `sendPrompt` takes an
  optional `{ mode }` override for this.
- Question card: an option whose label ends with "(Recommended)" shows a
  Recommended tag (the marker is hidden); `ask_user` description now asks the
  model to put the recommended option first with that tag.
- Planner no longer sees `exit_plan`; version 0.7.1; 41 tests pass.

## 0.8.0 — Phase 4 of next-plan: model catalog, parallel reads, arg repair (22 Dec ~18:00)

- New `src-tauri/src/model_catalog.rs`: `policy_for(model)` (context window,
  output limit, compaction share, vision, reasoning, reasoning_effort,
  batching) for DeepSeek, Claude, Gemini, OpenAI reasoning (o-series /
  gpt-5+ / codex), gpt-4.x, Grok, Kimi, GLM, Qwen, Llama/Mistral, with a
  default; `compaction_chars(model)` replaces `orchestrator::context_chars`
  and `COMPACT_SHARE`. `max_output_tokens`, `sends_temperature`,
  `model_takes_images` and `sends_reasoning_effort` all read the catalog.
- Batching guidance moved out of `editor.txt` into `BATCHING_GUIDANCE` and is
  added only when the policy says so (DeepSeek flash).
- Read-only tools in one response (`read_files`, `read_file`, `search_code`,
  `glob`, `list_directory`, `read_tool_output`) run in parallel, up to
  `MAX_CONCURRENT_READS = 8`, with results kept in call order; hooks keep the
  run sequential. `push_tool_result` holds the shared result handling.
- `llm_client::parse_arguments` + `repair_json`: broken tool arguments are
  repaired (control chars escaped, open string closed, trailing commas and
  dangling `"key":` dropped, brackets balanced) before falling back to
  `{"__raw": …}`. Used in `execute_tool`, `end_turn`/`exit_plan`,
  `write_todos` tracking and the subagent loop. `end_call_text` also reads
  `__raw`.
- Version 0.8.0; 44 tests pass.

## 0.8.1 — gap 1 from the photo booth report (23 Dec)

- `editor.log` in the app data folder (`%m-%d %H:%M:%S` lines): editor start
  (model, read_only, prompt size), stop (nudges, todo_nudges, needs_push,
  reply size, last 200 chars), nudge sent, todo nudge, recovery / give-up,
  end_turn / exit_plan (text size, had_text, summary size, argument keys),
  bare end_turn nudge, editor done (diffs, nudges, summary size). Trimmed at
  1 MB. Use it to see why a turn like run 38 stopped with an A/B/C menu.
- A bare `end_turn` (no message and no text before it) no longer ends the
  turn: it is treated as a stop, the tool result says the message is needed,
  and the nudge runs again (up to 3 nudges).
- `end_call_text` also reads `final_message`, `finalMessage`, `summary`,
  `text`, `reply`, `content` (then `__raw`).
- Version 0.8.1; 44 tests pass.

## 0.8.2 — the chat run after 0.8.1 (23 Dec ~00:50)

`editor.log` from the photo booth run at 00:50 showed exactly what happened:

- stop #1 (A/B/C "Which one should I build?") -> nudge 1
- stop #2 ("Building it: ..." — an announcement, no tool call) -> nudge 2
- 13 edits, then stop #3 (A/B/C "Which one should the button do?") -> nudge 3
- stop #4 (A/B/C again, mid-build, CTAs left dead) -> nudges 3/3, turn ended

So the nudges fire, the model answers them with text again, and the 3-nudge
cap ran out mid-build. Fixes in 0.8.2:

- `MAX_NUDGES` 3 -> 6 (`editor_nudge(nudges_sent, diffs)`): the reminder names
  the files already changed and says a half-finished change is worse than
  none; after a text-only answer it says the tool calls must be in THIS
  message; "a text-only reply stops the turn again".
- `editor.log` stays the place to look; 45 tests pass.

## 0.9.0 — round 2, items 1-6 (23 Dec)

1. Sponsored filter knows every ad shape seen: `**Sponsored:**`, `**Sponsored
   — …**`, `**Sponsored – …**`, `**Sponsored …**`, `**[Sponsored] …**`,
   `Sponsored Suggestion …`, `Sponsored:`, `Sponsored —` (`SPONSOR_TAGS`,
   `find_sponsor`); `sponsor_text` strips the label (bold or not) and keeps
   the link/text.
2. Browser tools: `browser_read { url, width, height }` runs headless Chrome
   `--dump-dom` and returns `Title: …` + the visible text (scripts and styles
   stripped); `browser_screenshot { url, width, height }` runs `--screenshot`
   into `.shaurya/screenshots/shot-HHMMSS.png` and shows the PNG in the chat
   (new `AgentEvent::Screenshot`, `screenshot` chat item). Both are in the
   read-only tool list. Prompt: use them instead of Chrome/puppeteer scripts;
   scratch files under `.shaurya/` and scripts deleted when done.
3. `git::init_and_commit(root, message)`: when a turn changed files and the
   project is not a repo, `git init -b main`, write a `.gitignore` if missing
   (`node_modules/ vendor/ target/ dist/ build/ .DS_Store .shaurya/ *.log`),
   add all and commit (falls back to a plain identity when none is set). A
   `Notice` event tells the user ("Started a git repo here and committed this
   turn (hash).").
4. History notes: `HistoryTurn.notes` (serde default). The app fills it with
   the turn's changed files (with +/- counts), the last review (400 chars)
   and the last notice (200 chars); `format_turn` adds a `Notes:` line.
5. Reviewer -> fix pass: `review_needs_fix(verdict)` (clean if it starts with
   "looks good/good" or says "no problems"; otherwise a problem word like
   "not shippable", "problems", "issue", "fix", "missing", "regression"…)
   triggers one more Editor run whose directive is the review text. Its
   diffs and summary are merged into the turn.
6. Auto-pick: when the nudges (6) are used up and the reply is still a
   question/menu, `pick_recommended` takes the letter after "I'd take/pick/…"
   or the first `A) B) C)` line, and one last round says "go with option X
   yourself now". Only once per turn.

Version 0.9.0; 49 tests pass; tsc clean.

## 0.9.1 — the A/B/C menu loop after 0.9.0 (23 Dec)

The 0.9.0 prompt rule ("Never end a reply with a menu of options") was not
enough: in the photo booth chat right after the install, the model still
stopped on a menu 6 times in a row, and the generic nudge only got another
menu back. What changed:

- `asks_user_to_choose(text)`: true when the reply ends with a question
  ("Which one?") or lists two or more options on their own lines (`A) …`,
  `**B)** …`).
- When that is true, the menu was already streamed to the chat, so the
  Editor emits `text_reset` before the nudge: the text block is cleared and
  the chat shows only the work that follows (the last text item is what
  history keeps).
- The nudge names the option: `editor_nudge(nudges, diffs, choice)` —
  "the menu is hidden from the chat now … go with option A yourself, do the
  work with tool calls in THIS SAME message … do not write another menu".
  The choice is `pick_recommended` (the model's own "I'd take A", else the
  first option). The auto-pick path also emits `text_reset`.
- `editor.log`: `nudge sent (N) menu=true choice=A`.
- Prompt: one line under `# Reply` — if you are about to write "Which one?"
  or A) B) C), pick one, say what you chose and call the tools instead.

Version 0.9.1; 50 tests pass; tsc clean.

## 0.9.2 — the first run on 0.9.1 (23 Dec, "not happy with colors")

0.9.1 worked for the menu: the Editor finished with `end_turn` on its first
pass, 0 nudges, no A/B/C menu (editor.log 02:53:36). Two new gaps:

1. The Reviewer names 6 problems, so the fix pass runs — and it answered
   "Fixing the review items: leftover scrims, the wrong contrast note, …"
   with no tool call. `looks_like_an_announcement` only knew "now …",
   "let me …", "running …"; a gerund opener like "Fixing …" was taken as
   the final answer, so no nudge fired, the fix pass changed 0 files and
   the review's items stayed unfixed.
   Fix: the announcement list now has the present-participle openers
   ("fixing ", "updating ", "adding ", "applying ", "swapping ",
   "changing ", "removing ", "replacing ", "adjusting ", "tidying ",
   "rewriting ", "reworking ", "patching ", "cleaning ", "checking ",
   "reviewing ", "correcting ", "finishing ", "setting ", "making ",
   "editing ", "reading ", "looking ").
2. The fix pass replaced the turn's final message even when it changed
   nothing. Now `editor.summary` takes the fix pass's message only when
   `fix.diffs` is not empty; otherwise the Editor's own message stands.

Version 0.9.2; 51 tests pass; tsc clean.

## 0.9.3 — quoted question, context meter, vision eye, CI (29 Dec)

The first planned step of `docs/to-100.md` ("Now / 0.9.x"):

1. `asks_user_to_choose`: any `?` in the last 400 characters counts, not
   only a text that ends in "?". On 0.9.2 the fix pass answered "…is it the
   palette itself you don't like, or is the layout that feels weak? If you
   tell me which…" and was read as `asked=false`. `editor_nudge` now takes
   `asked` and has a question-only text when there is no A/B/C option to
   name ("Your last reply ended with a question for the user, and it is
   hidden from the chat now…").
2. Context meter: `LlmClient::last_prompt_tokens()` keeps the prompt size of
   the last request; `RunFinished` gains `context_tokens` (the window from
   `model_catalog::policy_for`) and `context_used`. The status bar shows
   `ctx N%` (accent at 80 %), the run line shows `1.0M tokens · ctx 41%`,
   both with a title naming the window. Compaction logs
   `compacted earlier steps: N messages kept, budget … chars`.
3. Vision labels: `modelSeesImages(model)` in `src/lib/providers.ts` mirrors
   `policy_for`; the model menu puts an eye on models that can look at
   images and shows a note under the list when the active model is
   text-only; Settings says the same under Model ID.
4. CI: `.github/workflows/ci.yml` runs `npm ci`, `npx tsc --noEmit`,
   `npm run build` and `cargo test --release --lib` on `macos-latest` for
   pushes to `main`, tags and pull requests. The first run on `main` passed
   (run 52600447073), so the workflow is proven, not just written.
5. `docs/to-100.md` corrected where it was wrong: undo/redo/reject file
   already exist (in-memory journals, lost on quit), provider presets
   including Ollama already exist, and the 0.9.3 items are marked done.

Version 0.9.3; 51 tests pass; tsc clean.

## 0.10.0 — web tools and the token diet (30 Dec)

Items 1 and 2 of the 0.10 block in `docs/to-100.md`.

1. **`web_search`** (read-only): GETs DuckDuckGo's HTML results page
   (`https://html.duckduckgo.com/html/?q=…`) with a browser user-agent,
   parses the `result__a` / `result__snippet` anchors (`duckduckgo_results`),
   turns `uddg=` redirect links into the real address and returns up to 6
   results as `title / url / snippet`. No key, no signup. Checked against the
   live page: 10 anchors parsed, the first three results are the real
   Laravel validation pages.
2. **`read_url`** (read-only): plain HTTP GET with the same client (25 s
   timeout, 2 MB cap), HTML turned into text with `html_to_text`, cut to
   8000 characters. Answers "not a text page" for images/PDFs and 4xx/5xx
   with the status. Scripts do not run — the prompt says to use
   `browser_read` for a page that needs JavaScript.
3. Both are in `read_only_definitions()`, so the planner, plan mode and
   subagents get them; `editor.txt` and `planner.txt` list them.
4. **Token diet:** `prune_old_tool_outputs` cuts tool results older than the
   newest 10 to a 240-character head (`… (older output trimmed to save
   context)`) and drops their images. It runs only once a turn is over half
   its context budget and at most once every 6 new tool results, so the
   prompt prefix stays the same between steps and provider-side caches keep
   hitting; each pass logs `trimmed old tool results: A -> B chars, N tool
   results` in `editor.log`. The pass is idempotent and unit-tested.

Version 0.10.0; 53 tests pass; tsc clean; the CI run on the `v0.10.0` tag
passed.

## 0.11.0 — queue push, provider cooldown, bullet menus (31 Dec)

From the T.J. Potter session (`docs/tjpotter-session-report.md`): the first
big build worked (266 tool calls, 164 diffs, review fix pass, git init), the
two follow-ups died on provider caps, and a queued message could not be
pushed.

1. Queue "Send now": `pushQueued` in `App.tsx` moves the row to the front,
   clears the pause and stops the running turn, so the queue effect starts it
   straight away; `ChatPane.tsx` has a Send button on every queue row and the
   running placeholder reads "added to the queue · ⌘↵ sends now".
2. Provider cooldown in `LlmClient`: a provider that failed for good goes to
   the back of the same-model candidates for a while (429 → 90 s, 5xx → 45 s,
   unreachable → 30 s) instead of costing a request every step; a new turn
   starts with a fresh client. `provider_notice` no longer repeats an
   identical "Switched…" notice.
3. Menu options written as markdown bullets (`- **A)** …`) are recognised by
   `asks_user_to_choose` and `pick_recommended` (run 1 logged
   `asked=false choice=-` on one).

Version 0.11.0; 54 tests pass; tsc clean.

## 0.12.0 — the FreeMilk look (31 Dec)

The window was restyled after FreeMilk's design (screenshots of both apps on
the same Mac, 31 Dec):

- Palette: warm light-gray shell (#F2F0ED), white cards, near-black ink
  (#1D1D1F), orange accent (#E8752D, hover #F18745) replacing the green;
  system font first (SF on macOS). tailwind.config.js and the :root tokens
  in src/index.css are the one place this lives.
- Chat: `.fm-sky` — pale blue window with white snow dots and a white
  horizon (index.css), used by the empty state and the run view. User
  bubbles are white translucent rounded cards, not dark. Errors and notices
  are soft warm cards.
- Composer: one large white rounded card (26px), "Follow up..." placeholder,
  round white + button, Build/Plan segmented pill, model pill with icon
  (semibold), orange round send/stop pill.
- Sidebar: the rail icons sit in white round capsules (orange active), the
  sidebar panel is the shell colour, projects get squircle icons and bold
  names, the active chat is a white pill with an orange ring and glow.
- Header: breadcrumb "project › thread" with a folder squircle, Code/Chat
  segmented pill in a white capsule, round icon buttons on the right.
- Hard-coded greens in XTermView, SettingsModal, editorTheme and index.css
  moved to the orange accent.

Version 0.12.0; 54 tests pass; tsc clean.

## 0.13.0 — closer clone of FreeMilk (31 Dec)

Second pass after comparing FreeMilk and Shaurya screenshots side by side:

- Window shell is the darker warm gray (#E2E1E0); the sidebar is a rounded
  card (#F1F0EF) with the juice glass and "Hello, <name>" (30px bold); the
  rail is the orange pencil button plus two white capsules (chat, files,
  overview, search; settings and license avatar), orange accent #DE6F27.
- Sidebar lists every project (squircle laptop icon, bold name, chevron,
  collapse) with its chats underneath: the active chat is a white pill with
  an orange ring, a soft orange glow and a radial wash; the rest are plain
  rows with time. Search, rename, pin, fork, archive and delete still work.
- Chat: the `.fm-sky` gradient now carries `WinterScene` (hills, barn,
  Christmas tree with lights, the cow with a red hat and scarf, grass) at
  the bottom of the pane; user bubbles are white translucent cards; the
  assistant text is gray; step rows are a spinner and a label, tool rows are
  "✓ Ran `target`" with the details folding open; notices are soft white
  pills and errors soft warm cards.
- Composer: a white 28px card with the snowy ridge drawn along its top edge,
  round + button, segmented Build/Plan pill, model pill with the Shaurya
  mark, orange send/stop pill; below it the status line "📁 project" and
  "Plan: Off".
- Header: no Code/Chat pill any more (Build/Plan lives in the composer), plain
  folder icon in the breadcrumb, round gray icon buttons.
- Startup: the app reopens the last project and its newest chat (like a
  desktop app picking up where it left off) instead of the Projects page.
- Chat text colour for Markdown is gray (#5d6472).

Version 0.13.0; 54 tests pass; tsc clean.

## 0.14.0 — matching FreeMilk the rest of the way (31 Dec)

- Rail: the top capsule has five icons like FreeMilk (chat with a working
  badge, puzzle = files, box = new project, globe = search, cloud = license);
  the bottom capsule has flame (with the working count), gift (license),
  phone and palette (settings), and the "⋯" button sits under it.
- Chat rows show the little whale glyph for DeepSeek chats (like FreeMilk's
  row mark) in place of the time, and the time on other models.
- WinterScene raised so the barn, tree and cow sit above the composer
  (viewBox 1200x400, elements end at y ~230; the field fills behind the
  composer).

Version 0.14.0; 54 tests pass; tsc clean.

## 0.15.0 — the rail works and the chat behaves like FreeMilk's (31 Dec)

- Left rail is real navigation now: chat icon = Chats (projects and their
  threads), puzzle = Integrations view (Providers, Skills, MCP servers,
  Hooks cards that open Settings or the skills/mcp/hooks windows), box =
  Artifacts view (files under `shaurya-artifacts/` in the project, click to
  open), globe = Browser tab in the right panel, cloud = License. Bottom
  capsule: flame (working count, goes to Chats), gift = License, phone and
  palette = Settings; the "⋯" button is a small menu (Settings, License,
  Open project, Refresh chats).
- Chat while a run is going, the FreeMilk way: a "Working for m:ss" line
  with the Shaurya mark and a live timer replaces the pipeline step rows
  (Context Finder / Planner / Editor / Reviewer are not shown any more);
  the streaming text gets the soft blur + pulse (`.fm-stream`); tool rows
  read "Running `target` …" while pending and "Ran `target`" after; the
  composer shows the pause glyph on the orange button.
- Tool verbs in `src/lib/format.ts` are short (Ran, Read, Edited, Wrote,
  Searched, …) and cover the web and browser tools.

Version 0.15.0; 54 tests pass; tsc clean.

## Next steps

1. In the app, on 0.10.0: ask a question that needs the web ("what changed in
   Laravel 12 validation?") and watch `web_search` / `read_url` in the tool
   list; then a long multi-file turn and check `editor.log` for
   `trimmed old tool results` and a lower `ctx N%`.
2. The vision path (A1/A4): needs a vision-capable model in Settings — the
   three configured providers (`deepseek-v4.1-flash`, `glm-5.3-flash`) are
   text-only. Add a Gemini, Claude or GPT-4o key; the model menu marks it
   with an eye (0.9.3).
3. Still open from `docs/to-100.md`: B1 (per-turn digest into the next
   turn's history), C1 (plan mode live test), F1 (approval layer), H2 (eval
   suite), J1 (LICENSE — the owner's choice).

## Reference paths (read-only)

- Previous chat history:
  `~/Library/Application Support/FreeMilk/PCChats/E264E67F-2224-41DF-B354-303960A01CDD/history.json`
- Shaurya app sessions (photobooth evidence):
  `~/Library/Application Support/com.shauryasharma.shaurya/sessions/thread-5d526168-12f8-4f28-b2d9-3345d546bf4e.json`
- Freebuff orchestrator bundle (comparison):
  `~/Library/Application Support/Freebuff/orchestrator-bundles/0.0.212-b2720.1/orchestrator.js`
