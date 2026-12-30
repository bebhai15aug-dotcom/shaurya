# T.J. Potter Trucking session — report (31 Dec, on 0.10.0)

Evidence: session `thread-0ddcf026-fb59-4af7-89b9-758bed232b9d.json`
(3 runs, 442 items), `editor.log`, and the project folder
`~/Desktop/tjpottertrucking`. This is the first big real build on the 0.9/0.10
harness.

## What was built (run 0)

Prompt: a 25,749-character spec ("T.J. POTTER TRUCKING – COMPLETE WEBSITE
REDESIGN & TRANSPORTATION MANAGEMENT PORTAL"). One turn, 01:09:45 → 01:36:57
(27 minutes):

- 266 tool calls: `write_file` 135, `run_terminal_command` 72, `edit_file`
  30, `read_url` 11, `read_files` 10, `read_file` 5, `list_files` 2,
  `write_todos` 1. 164 diffs.
- A full Next.js app in `~/Desktop/tjpottertrucking`: public site, auth,
  customer portal, admin, API routes, Prisma schema and migrations, storage,
  Vitest tests, ESLint config, 14 KB README.
- The Reviewer found 6 problems (`.env` tracked with a live secret, a stale
  `NEXTAUTH_URL`, a mangled config, an untested gap…). The fix pass closed all
  six, the tests caught a real bug (`sanitizeFileName` allowed `..`) and it
  was fixed in the source, then lint, tests and the production build passed.
- `git init` + first commit `f0eecb3` at the end.
- Context stayed at 35 % (44,711 of 128,000) because the new pruning ran:
  `trimmed old tool results: 154037 -> 113599 chars, 17 tool results` and
  `153789 -> 78810 chars, 47 tool results`.
- Tokens: 11.5 M prompt / 235.6 k completion (about 43 k prompt tokens per
  call over 266 calls). Three failovers at the start (Free PI AI
  `rate_limited`, 10 requests per minute).

`read_url` was used 11 times; run 1 used `browser_read` 12 times and
`browser_screenshot` once to look at the running app.

## What went wrong

1. **Provider caps ended runs 1 and 2.**
   - Free PI AI: first 429 `rate_limited` (10 requests a minute), then 429
     `daily_cap`: "Per-user daily cap of $0.50 reached; resets at UTC
     midnight" from about 01:40.
   - After that every step tried Free PI AI first, got 429, switched to
     SandBase AI and emitted a "Switched from Free PI AI to SandBase AI"
     notice — **5 times in run 1 and 21 times in run 2**.
   - SandBase AI's free model then hit its own limits: HTTP 503 "server is
     overloaded" ended run 1 ("run the app in browser to check what we have
     done so far") at about 01:47; HTTP 429 "Free model daily limit reached:
     200 requests per day" ended run 2 ("continue") at 02:20:50 after 50 tool
     calls and two prunes (`169123 -> 133011`, `157515 -> 102724`). The work
     stopped mid-turn; the user saw a raw JSON error.
   - The third configured provider ("Custom provider", Free PI AI address,
     model `/model glm-5.3-flash`) never ran: failover only goes to a
     provider with the same model, and that model id differs (it also looks
     mistyped).
2. **The A/B/C habit is still there.** Run 0 needed 6 nudges + auto-pick in
   the editor pass and again 6 nudges + auto-pick in the fix pass (14 nudges,
   2 auto-picks in 27 minutes). Each nudge still led to real work (30, 11,
   24, 27, 35 tool calls between menus), so nothing was blocked — each pause
   cost one round trip, and 0.9.1/0.9.2 hid the menus and named option A.
   Run 1 asked with a markdown bullet list (`- **A)** …`); the option parser
   did not allow the leading dash, so it was logged `asked=false choice=-`,
   the menu stayed in the chat and the nudge did not name option A.
3. **Run 1 saved no stats** (`stats: {}`) because it ended with an error
   instead of `run_finished`.
4. **The queue could not be pushed.** A message typed while the turn runs
   goes into the queue and starts only when the turn ends. The queue rows
   could be moved or removed; the only way to send one now was ⌘↵ in the
   composer (which stops the turn), and nothing said so.

## What 0.11.0 changed

- **Send now on the queue:** every queued row has a Send button. It moves
  that message to the front of the queue, stops the running turn and starts
  the message straight away. The composer hint while running now reads
  "added to the queue · ⌘↵ sends now".
- **Provider cooldown:** `LlmClient` remembers a provider that just failed
  (429 → 90 s, 5xx → 45 s, unreachable → 30 s) and tries the other
  same-model providers first for that while, so a capped provider is not
  charged a request on every step. A new turn starts with a fresh client.
- **One switch notice:** identical "Switched from X to Y: …" notices are
  shown once instead of every step.
- **Bullet menus:** option lines like `- **A)** …` now count for
  `asks_user_to_choose` and `pick_recommended`.

## What to do next from this session

- Fix the third provider (real model id) or add another working key: with
  both free providers at their daily caps the app had nothing left. Failover
  to a different model (E3 in `docs/to-100.md`) is still open.
- Turn the raw provider error into a plain sentence when a daily cap is hit
  (what was reached, when it resets, what to switch to).
- Steering (C4): a pushed message currently stops the running turn; letting
  the running turn see it at its next step would keep the work that was cut.
