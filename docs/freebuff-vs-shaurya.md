# Freebuff vs Shaurya — harness reverse engineering

Source: `~/Library/Application Support/Freebuff/orchestrator-bundles/0.0.212-b2831.1/orchestrator.js`
(11.8 MB bundled JS, readable names for prompts and constants). Everything
below is read from that file, not guessed. Shaurya numbers are from
`src-tauri/src` at 0.6.0.

## The one-line difference

Freebuff's coding agent ("Buffy", `base3`) is **one loop with tools** and a
short, hard-working prompt; most of its robustness is in the runtime around
the loop: retries, stream-recovery prompts, compaction, budgeting, and the app
UI (question card, plan approval, approvals). Shaurya now has the same loop
shape and most of the same tools, but a smaller runtime around it and a free,
flaky model path.

## Side by side

| Area | Freebuff (0.0.212) | Shaurya (0.6.0) |
| --- | --- | --- |
| Agent shape | Single-loop "Buffy" (base3); no planner/context/reviewer stages | Context Finder (skipped ≤ 40 files) → Planner (read tools, 4 rounds) → Editor → Diff Reviewer |
| Step budget | `MAX_AGENT_STEPS_DEFAULT = 600`, subagent `200` | `MAX_EDITOR_STEPS = 160`, subagent `30` |
| Turn end | `end_turn` in the tool set; `TURN_ENDING_RULE` tells the model a reply without a tool call ends the turn | `end_turn` tool (0.6.0) + nudge up to 3 on question/menu/announcement |
| Tools in the loop | 9: `read_files`, `str_replace`, `write_file`, `run_terminal_command`, `code_search`, `glob`, `list_directory`, `read_tool_output`, `write_todos` | 17 incl. `ask_user`, `end_turn`, `spawn_subagent`, `create_artifact`, images in `read_files` |
| Tool platform (other agents) | ~40 (`toolParams`): `ask_user`, `end_turn`, `exit_plan`-flow, `spawn_agents`, `web_search`, `read_url`, `browser_logs`, `generate_image`, `render_ui`, `task_completed`, `think_deeply`, … | 17 |
| Calls per response | `MAX_TOOL_CALLS_PER_RESPONSE = 100`, reads 8 in parallel | no cap, sequential |
| Question tool | `ask_questions`/`ask_user`: header, 2–4 options, recommended first, `multiSelect`, free text; answer returns as tool result in the same turn; guidance: "Ask the user only when you cannot continue without information that you cannot find yourself… Do not ask for permission to do work the user already asked for." | `ask_user` tool + Question card (options, free text, Skip); prompt says the same thing in different words |
| Plan mode | Strict read-only; `exit_plan` shows the plan and the user's **approve switches the thread to build and queues implementation** | Editor read-only "plan" mode; no approve→build switch |
| Verification | `AGENT_VERIFICATION_GUIDANCE`: smallest check only; do not add tests, screenshots, click-throughs unless asked; say what you saw | "smallest check" in `editor.txt`; no "do not add extra checks" rules; the 15:20 run wrote a headless-Chrome harness on its own |
| Retries | 3 retries per message with backoff 1 s → 8 s on 408/409/429/5xx; **stream recovery** up to 3 in a row with tailored prompts (stream interrupted, output limit while reasoning, reasoning-only) | 3 attempts for empty/canned replies, rotating to the next same-model provider; error retry on 408/429/5xx; no reasoning-only prompt |
| Compaction | At **80 %** of window; structured summary (Objective / Requirements / Decisions / Work State / Next Move / Relevant Files / Important Context / Latest Exchange); DeepSeek-flash policy has its own cache timings | At **60 %** of window; plain "earlier steps" notes |
| Follow-up nudge | If `write_todos` has open items and the model suggests follow-ups, nudge up to 3: "your to-do list still has N unfinished items… continue now" | TODO list is advisory |
| Prompts | Simple English **ASD-STE100**; `REMAINING_STEPS` placeholder in the prompt; `BATCHING_GUIDANCE` only for DeepSeek flash; `TURN_ENDING_NOTE` for a few models | Simple English; step note only in the last 15 steps; batching always |
| Quality check | `TASK_CHECK` sample rate 10 %, timeout 5 min, up to 3 feedback passes, model calls `report_task_check` yes/no/undecided | Diff Reviewer runs on every diff turn (a full model call each time) |
| Turn review | `TURN_REVIEW_PROMPT` gives the user buttons + a verdict (ready / needs_changes / not_promising) after the turn | Reviewer text shown in a card |
| Models | Catalog with ~90 model IDs (Claude 4.6–5.x, GPT-5.5–6.x, Gemini 3.x–4, Grok, Kimi, Qwen, DeepSeek v4.1 flash, GLM…), per-provider options, `data_collection: deny` | User-managed OpenAI-compatible / Anthropic providers; settings list |
| Elevation | `request_elevation` shows the exact command; runs only after approval. No `sudo` in the shell | No privilege layer; Full Disk Access is a manual Mac setting |

## What Freebuff does that Shaurya does not

1. **Reasoning-only recovery prompt.** Freebuff names the exact failure your
   Free PI AI gateway showed ("The response ended after reasoning without
   producing an answer or tool call. Continue this step, think more briefly,
   and get to the response or tool calls quickly."). Shaurya retries the same
   request instead — which fails again when the gateway keeps answering with
   the canned text.
2. **600 steps** (vs 160) and **200** for subagents (vs 30), with
   `REMAINING_STEPS` in the prompt, not just a late warning.
3. **Compaction at 80 %** with a fixed summary format (Objective, Requirements,
   Decisions, Work State: Completed/Active/Blocked, Next Move, Relevant Files,
   Important Context, Latest Exchange) instead of "earlier steps" notes.
4. **Todo follow-up nudge**: unfinished todos keep the agent going instead of
   ending the turn.
5. **Plan approval that switches to build** (`exit_plan`), instead of a
   read-only plan turn.
6. **A cap of 100 calls per response** with 8 reads in parallel, plus a repair
   message when a response goes over the cap ("Do not repeat a call whose
   result you already have…").
7. **A much bigger tool platform**: web_search, read_url, browser_logs,
   spawn_agents, generate_image, render_ui, task_completed, think_deeply.
8. **Model catalog + per-model policies** (compaction policy, batching only
   for DeepSeek flash, turn-ending note for a few models, prompt caching
   timings).
9. **Verification restraint**: Freebuff tells the model *not* to write tests,
   scripts or Chrome harnesses for routine edits; Shaurya lets it run wild
   (and it did in the photobooth run).
10. **Task check**: a 10 % sample of turns gets an independent judge.

## What Shaurya has that Freebuff's Buffy does not

- A **Planner** that can read the code before planning (Freebuff's Buffy goes
  straight to tools).
- A **Diff Reviewer** on every changed turn (Freebuff reviews the turn through
  the UI buttons/verdict prompt instead).
- **Context Finder** for big projects.
- `spawn_subagent` inside the loop, `create_artifact`, `ask_user` card,
  Sponsored-ad banner, retries that rotate to the next same-model provider
  (Freebuff runs on its own hosted models, so it has no ad gateway to dodge).

## What has the biggest payoff for Shaurya next

1. **Reasoning-only / output-limit recovery messages** like Freebuff's three
   `StreamSignal` recovers (cheap, directly fixes the free-gateway failures).
2. **Raise the Editor budget to ~400 steps** and put `REMAINING_STEPS` in the
   prompt (cheap).
3. **Compaction at 80 %** with Freebuff's fixed summary sections (medium;
   better summaries mean fewer restarts after compaction).
4. **Todo follow-up nudge** (small; stops "suggest followups and stop" with
   open todos).
5. **Verification restraint** text from `AGENT_VERIFICATION_GUIDANCE` (tiny —
   stops the Editor from writing `_smoke.html`, `crm_test.js` and Chrome
   harnesses nobody asked for).
6. **Plan approve → build**: make `plan` mode call `exit_plan` and switch the
   tab to build with a queued turn (UI work).
7. **Model catalog** (static presets + per-model compaction: DeepSeek flash
   gets its own policy) — bigger.
