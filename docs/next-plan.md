# What next — plan after the Freebuff reverse engineering

Everything here comes from the gaps in `docs/freebuff-vs-shaurya.md`. Order is
payoff first: the things that change how the app feels in a session come before
polish. Each phase ends with `cargo test`, `npx tsc --noEmit`, a headless CRM
run (`examples/headless`), a commit, and only then a new version bump + DMG.

## Phase 1 — stop losing turns (1–2 days, biggest win)

1. **Recovery messages for half-finished replies** (`llm_client.rs`,
   `orchestrator.rs`).
   - Today: a reply with no text and no tool call is retried with the same
     request; if the gateway keeps returning reasoning only, the turn ends.
   - Do what Freebuff does: detect three cases and send a *recovery user
     message* instead of silently retrying —
     - reasoning-only: "The response ended after reasoning without producing
       an answer or tool call. Continue this step, think more briefly, and get
       to the response or tool calls quickly."
     - output limit while reasoning: "The response hit its output token limit
       while still reasoning… Redo this step thinking much more briefly…"
     - stream interrupted (no finish reason / no usage): "The response ended
       without a supported completion signal… Continue from where it left
       off."
   - Cap consecutive recoveries at 3 per turn, then show the give-up message
     ("The model kept ending after reasoning without producing a response…").
   - Keep the existing canned-text retry + provider rotation for the Free PI
     AI empty reply.
2. **Step budget 160 → 400** and a real remaining-steps line
   (`orchestrator.rs`, `prompts/editor.txt`). Put "You have N steps left" in
   the editor request and refresh it every step, like Freebuff's
   `REMAINING_STEPS` placeholder, instead of a warning only in the last 15.
   Subagent 30 → 100.
3. **Verification restraint** (`prompts/editor.txt`). Port the short version of
   Freebuff's rules: run the smallest check; do not write tests, test scripts,
   screenshots or browser click-throughs for a routine change unless the user
   or the project asks. Stops `_smoke.html` / `crm_test.js` / Chrome harness
   runs nobody asked for.

## Phase 2 — context and todos (2–3 days)

4. **Compaction at 80 % with Freebuff's fixed summary format**
   (`orchestrator.rs`). Replace the loose "Earlier steps of this turn" note
   with a structured summary: Objective / Requirements / Decisions / Work State
   (Completed · Active · Blocked) / Next Move / Relevant Files / Important
   Context / Latest Exchange. Raise `COMPACT_SHARE` 60 → 80. Keep the newest
   reads and the tool-call pairing intact.
5. **Todo follow-up nudge** (`orchestrator.rs`). If the last `write_todos` has
   open items and the Editor stops without a tool call (or suggests
   follow-ups), nudge up to 3 times: "your to-do list still has N unfinished
   items… continue now". Stop nudging when the list did not change.

## Phase 3 — plan mode that builds (2–3 days, UI work)

6. **Plan approve → build.** Plan mode's Editor finishes with `exit_plan`
   (markdown plan). The chat shows an Approve button; approving turns plan
   mode off for that tab and queues the same prompt as a normal build turn.
   Freebuff's rule applies: "you never leave plan mode on your own".
7. **Question card polish**: mark the recommended option when the model gives
   one ("(Recommended)"), keep free text and Skip (already there).

## Phase 4 — platform (bigger, do when 1–3 are proven)

8. **Static model catalog** with per-model policy: compaction share/caching
   timings (DeepSeek flash gets its own), batching guidance only where it
   helps, output limits, vision flag (replaces `model_takes_images` guesses).
9. **Parallel read-only tools**: run `read_files`, `search_code`, `glob`,
   `list_directory` up to 8 at once and keep results in call order.
10. **Tool-call repair**: when a tool call's arguments are not valid JSON
    (SandBase truncates them in live runs), try to repair (close the string /
    object) before falling back to `{"__raw": …}`.

## How each phase is checked

- `cargo test --release --lib --offline` (35 tests now; add tests for every
  new rule — recovery classification, compaction prompt, todo nudge, exit_plan).
- `npx tsc --noEmit`.
- `src-tauri/target/release/examples/headless <dir> "<prompt>"` CRM run:
  finishes all files, no A/B/C menu, no "could not produce" ending.
- `node tools/release/build.mjs`, copy to `/Applications`, relaunch, bump the
  version (0.6.1 for Phase 1, 0.7.0 for Phase 2–3), commit each phase.

## Not planned (needs a server or a paid product decision)

- Hosted model catalog, credits, task-check sampling, sponsored tasks, cloud
  workspaces, preview/screenshot tooling — those need infrastructure or a
  browser driver Shaurya does not ship today.
