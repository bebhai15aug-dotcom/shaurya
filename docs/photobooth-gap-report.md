# Photo booth session — gap report (23 Dec, after 0.8.0)

Evidence: Shaurya session `thread-5d526168…json` (39 runs, project
`~/Desktop/Client-projects/expressionsphotobooth`, Laravel + Filament, Free PI
AI / deepseek-v4.1-flash), and the project folder itself. Compared against
Freebuff (`docs/freebuff-vs-shaurya.md`) and FreeMilk.

## What went right

- The Laravel site got built: `resources/views/pages/*`, `resources/css/app.css`,
  `resources/js/app.js`, Filament resources under `app/Filament`, feature tests,
  `public/build`. Builds, serves on :8000, `php artisan test` was used.
- Phase 1 recovery ran live: `[editor] recovery output_limit #1` after the
  gateway cut a reply, and the turn continued.
- The tool-call repair handled one garbled `read_files` call (run 38).
- Sponsored banner appeared 3 times where the ad matched `**Sponsored:**`.

## Gaps, most important first

### 1. The turn still ends with "A) B) C)" and no fix (run 38, on 0.8.0)

Prompt: "main part still it looks like a form but i told you it should be
interactive and if i click button check my date it should open in modal".
The Editor explored, wrote `.shoot.mjs` + `.probe.mjs`, used headless Chrome
over CDP, found the real cause (Tailwind's `margin: 0` reset un-centres the
`<dialog>`), then stopped with "How far should I go? **A)** Centre it only…
**B)**… **C)**…". Nothing was changed. Reviewer: "The diff contains no fix at
all — it adds two debugging scripts and nothing else."

`needs_push` would say true for that text (question mark + A/B/C), and nudges
were 0, so either the nudge did not fire or the nudged reply ended silently
(a bare `end_turn` with no `message`, or a `message` under another key — old
runs ended "I'll take A unless you say otherwise." the same way). Need a small
log file from `run_editor` (stop / nudge / end_turn args) to see which; that is
the first thing to add. Rubric: a 400-step turn that found the bug must fix it.

Earlier runs 21–35 show the same: every second turn ends with a menu
("I'll take A unless you say otherwise.", "Which do you want?", "How far
should I go?").

### 2. No vision and no built-in browser/preview tool

`deepseek-v4.1-flash` is text-only. `read_files` attached `.shots/1-form.png`
and `2-modal.png`; the model got "(this model cannot look at images.)". So it
had to write its own CDP scripts (`.shoot.mjs`, `.probe.mjs`) and measure DOM
rects by hand, and it left `.shots/` and both scripts in the project. Three
turns complain about looks ("It looks pathetic… 10 year old kid mindset",
"I am not happy with the design", "looks like a college project") and the
agent can only answer with "Only headless status codes were measured, not the
visual result."

Freebuff has preview/screenshot tools in the loop and vision models. Shaurya
ships a BrowserPanel (`src-tauri/src/browser.rs`) but the agent has no tool
for it. Gaps:

- agent tools: `browser_open`, `browser_snapshot` (text + screenshot),
  `browser_click` / `browser_read` on the built-in panel or a CDP helper
  speaking to Chrome (Chrome is installed — the agent used it itself);
- give the screenshot to the user as an image in the chat (we already render
  Markdown images? check), and `read_files` images only help when the model
  is a vision model — say so in the prompt rather than making the model
  guess;
- mention in the model catalog UI which models can see images.

### 3. Sponsored ads in other shapes leak into the message

The gateway sends at least five forms:

- `**Sponsored:** Appy Pie — …` (caught, shown as a banner)
- `**[Sponsored] [Appy Pie](…) ** — …` (leaks)
- `**Sponsored Suggestion — Decision Required** - **[Sponsored] [Appy Pie](…)**` (leaks)
- `**Sponsored — [NOVADA](…)**: a hosted browser-automation…` (leaks — run 38)
- "On the app-builder offer from earlier — **Sponsored:** Appy Pie…" (leak)

In run 38 the NOVADA paragraph and "Do you want to use NOVADA, pick a different
route, or skip it? Skipping the paid service…" are in the visible message.
The filter only knows the exact `**Sponsored:**` paragraph. Broaden
`FilterMode::Sponsored` to any paragraph that starts with `**Sponsored`,
`**[Sponsored]`, `Sponsored —`, or contains `**Sponsored Suggestion` — and
carry on stripping the model's own reply to the ad ("Skipping the paid
service…") if it follows the ad block.

### 4. No git in the project

`git status` in `expressionsphotobooth` says "not a git repository". Nothing
was ever committed, so no diff history, no rollback, no branch for the
rewrites. Freebuff works on git (commits, branches, PRs). Shaurya's prompt
forbids `git push`/`reset` but never suggests `git init`. Add: when the
project has no `.git` and the turn writes files, `git init` + one commit at
the end of the turn (or offer a button in the UI). The prompt can say so.

### 5. Very heavy turns

- run 28: 85 tool calls (50 `run_terminal_command`), 3.4M prompt tokens,
  49.5k completion tokens for one turn.
- run 33: 1.0M prompt tokens; run 35: 1.2M; run 37: 0.78M; run 38: 0.65M.
- Whole session: 13.95M tokens.

The agent re-reads whole files every turn (`read_files` with full pages of
500–600 line Blade files) and runs many artisan/npm/sqlite commands. The 80 %
compaction helps inside a turn, not across turns: each new turn re-sends the
full project state. Ideas: keep a short "project map" (from the previous
turn's summary: Relevant Files / Important Context) in the history digest —
Freebuff's `## Relevant Files` and `## Important Context` sections; make the
history digest for the next turn say what files were touched and what was
verified; suggest `handle-branch` reads with offsets.

### 6. `ask_user` and plan mode were never used

Across all sessions: 0 `question` items and 0 `exit_plan` items; every run had
`mode: ""`. The card and plan approval exist but the model never reaches for
them — it writes A/B/C menus in prose instead. Either teach the Editor harder
("when you really need an answer, call ask_user; never a prose menu") or make
the prose menu impossible to end a turn with (see gap 1). Plan mode was not
tried in the app yet — that needs a user test.

### 7. Small things

- run 36 ("if you are that smart why dnt you jst completly build this for
  me…") saved with 0 items and no stats; run 37 was "continue". An aborted
  turn leaves no record of why (cancelled, error, or empty reply).
- One `read_files` call arrived with garbage args (`files: [{limit: 130},
  {': ': null}]</dev/null>`, path …) — the repair made it "ok"; worth logging
  when the repair path is used.
- The agent wrote into the project: `.shoot.mjs`, `.probe.mjs`, `.shots/`,
  `shaurya-artifacts/your-website-in-plain-english.md`, `tests/Feature/SiteTest.php`,
  `.phpunit.result.cache` — some are its own verification (gap 2), some are
  clutter. The verification-restraint prompt helps only when a browser tool
  is available instead.
- `read_files` output for the screenshots says "(image attached)" while the
  model cannot see it — misleading.

## Order to fix

1. **Find out why the nudge did not save run 38** — add `[editor]` log lines
   to a file in the app data folder (`editor.log`), reproduce in the app, and
   make end_turn/exit_plan-with-no-args count as "stopped" (nudge again).
2. **Browser/preview tools** for the agent — `browser_open`, `browser_read`
   (visible text + DOM sizes), `browser_screenshot` (saves a PNG, shows it in
   the chat) using the built-in panel or headless Chrome. Mention a vision
   model in the UI.
3. **Sponsored filter**: strip every paragraph that starts with
   `**Sponsored`, `**[Sponsored]`, `Sponsored —`, `**Sponsored Suggestion`.
4. **Git**: `git init` + commit when the project has no repo (and mention it in
   the turn summary).
5. **History digest with files/decisions** to cut the 1M-token turns; fewer
   whole-file re-reads.
6. `ask_user`/plan-mode prompt nudges (tiny) — and test plan mode in the app.
