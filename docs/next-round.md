# Round 2 plan — after 0.8.2 and the photo booth run that worked

The 01:00 run ("so build it now what are you waiting for") finished without a
single nudge: 26 tool calls, 7 files, `end_turn` with `final_message`, tests
16 passed / 78 assertions, headless Chrome checks, Reviewer "Met in
substance". What is still left from the sessions, in order:

## P0 — still breaks a real session

1. **Sponsor filter: cover every ad shape the gateway sends.**
   Caught today: `**Sponsored:** …`. Leaks seen in the sessions:
   - `**Sponsored — [NOVADA](…)**: a hosted browser-automation…` (run 38)
   - `**[Sponsored] [Appy Pie](…)** — …`
   - `**Sponsored Suggestion — Decision Required** - **[Sponsored] …**`
   - "Before I run it, one option was suggested for this step:" + the ad
   - "The pause request that appeared in the tool output…" (01:00 run)
   Fix `FilterMode::Sponsored` to cut any paragraph whose text contains
   `Sponsored` (bold or not, colon or dash), skip a leading "one option was
   suggested…" paragraph, and ignore the model's own one-line reply to it
   ("Skipping the paid service…", "Do you want to use …? …skip it"). Test the
   exact strings from the sessions.

2. **Browser tools for the agent** (the 01:00 run still installed
   `puppeteer-core` and wrote `.check-modal.mjs`; run 38 wrote `.shoot.mjs` +
   `.probe.mjs`).
   Shaurya already has a BrowserPanel (`src-tauri/src/browser.rs`) the agent
   cannot reach. Add tools:
   - `browser_open { url }` — opens the built-in panel at the URL (the dev
     server the Editor just started);
   - `browser_read` — the visible text of the page (what a person sees);
   - `browser_screenshot { full_page? }` — saves a PNG under the app data
     folder and shows it in the chat (a new `Suggested`/image event) so the
     user (and a vision model) can look;
   - `browser_click { target }`, `browser_type { field, text }` — drive the
     page for checks.
   Update the Editor prompt: use the browser tools instead of writing
   Chrome/puppeteer scripts; a text-only model cannot see images, so say that
   and take the measurements from `browser_read`; delete temporary files.
   Surface the catalog's `vision` flag in the model menu, and hint that UI
   work is better with a model that can see.

3. **Git in a project that has none.**
   `expressionsphotobooth` is still not a git repo: no diff history, nothing
   to roll back. Add: if the project has no `.git` and the turn writes files,
   run `git init`, add and commit at the end of the turn (message: the turn
   request one line), and mention it in the final message. A button
   "Enable version history" in the project menu would do the same by hand.

4. **History digest per turn (cut the 1M-token turns).**
   Every turn re-reads the whole project (runs of 0.65M–3.4M prompt tokens).
   `buildHistory` sends only prompt + final text. Send instead the
   structured summary sections of the last turn — Objective, Decisions, Work
   State, Relevant Files (with what changed), Important Context — so the
   next turn starts knowing what was touched and verified. Keep the last
   two turns in full; older turns as one-line digests.

## P1 — polish that changes how it feels

5. **Reviewer → fix loop.** Runs 28–40 show the Reviewer catching real
   problems (dead CTA on four pages; `aria-disabled` on booked days; focus
   skips taken days) after the Editor has stopped. When the verdict is not
   positive and the Editor changed files, feed the verdict back to the
   Editor for one bounded fix pass (max 2 rounds) before the turn ends.
6. **When the menu is the final answer.** With 6 nudges the model now
   usually finishes. When the last message is still an A/B/C menu, pick the
   option the model itself recommends ("I'd take A", "I'd pick A") and give
   it one last round with "Go with A — do it now." (autopilot), instead of
   showing the menu to the user.
7. **Plan mode live test.** `exit_plan` → Approve & build has only been
   unit-tested. Try it in the app; check the report from the run.
8. **Leftovers in the project.** `.check-modal.mjs`, `.shots/` (and the
   `puppeteer-core` no-save install). Prompt rule: scratch files go under
   `.shaurya/` (git-ignored) and are removed when the turn is done.

## P2 — bigger things

9. **Turn review like Freebuff's**: a verdict on the turn (ready / needs
   changes / not promising) with buttons.
10. **`web_search` and `read_url`** so the agent can check docs and errors.
11. **Publish**: push the commits to GitHub and upload the 0.9.0 release files
    (`Shaurya.app.tar.gz`, `.sig`, `Shaurya_0.9.0_aarch64.dmg`, `latest.json`)
    to the GitHub release the Update URL points at.
12. **Small**: an aborted run should record why (run 36 saved 0 items);
    log when the repaired-arguments path is used; the "(image attached)" note
    should say the model cannot see it when the model is text-only.

## Order

1 → 2 → 3 → 4 → 5 → 6 → publish. 1 and 3 are small; 2 is the biggest
visible win for web work; 4 cuts the token bill.
