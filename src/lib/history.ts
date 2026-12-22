import type { Run } from "../types";

/// One earlier turn of this chat. The app sends every turn; the backend
/// compresses the older ones only when the chat is too big for the model.
export interface HistoryTurn {
  prompt: string;
  reply: string;
  /** Short notes for the next turn: files changed, the review. */
  notes: string;
}

function recapText(run: Run): string | null {
  for (const item of run.items) {
    if (item.kind === "recap") return item.text;
  }
  return null;
}

function changedFiles(run: Run): string[] {
  const out: string[] = [];
  for (const item of run.items) {
    if (item.kind === "tool" && item.diff) {
      const change = `${item.diff.path} (+${item.diff.added} -${item.diff.removed})`;
      if (!out.some((entry) => entry.startsWith(`${item.diff!.path} (`))) {
        out.push(change);
      }
    }
  }
  return out;
}

function finalReply(run: Run): string {
  let last = "";
  for (const item of run.items) {
    if (item.kind === "text" && item.content.trim()) last = item.content.trim();
  }
  if (!last) {
    if (run.error) return `Failed: ${run.error}`;
    if (run.cancelled) return "(cancelled)";
    return "";
  }
  const files = changedFiles(run);
  return files.length > 0 ? `${last}\n[Files changed: ${files.join(", ")}]` : last;
}

/// Files changed and the review of one turn, for the next turn's notes.
function turnNotes(run: Run): string {
  const lines: string[] = [];
  const files = changedFiles(run);
  if (files.length > 0) lines.push(`Changed: ${files.join(", ")}`);
  const reviews = run.items.filter((item) => item.kind === "review");
  const review = reviews[reviews.length - 1];
  if (review && review.kind === "review") {
    const text = review.text.replace(/\s+/g, " ").trim();
    if (text) lines.push(`Review: ${text.length > 400 ? `${text.slice(0, 400)}…` : text}`);
  }
  const notices = run.items.filter((item) => item.kind === "notice");
  const notice = notices[notices.length - 1];
  if (notice && notice.kind === "notice") {
    const text = notice.text.replace(/\s+/g, " ").trim();
    if (text) lines.push(`Note: ${text.length > 200 ? `${text.slice(0, 200)}…` : text}`);
  }
  return lines.join("\n");
}

/// Every finished turn in the tab, oldest first. A manual /compact run becomes
/// one summary turn so the model still sees what was decided before it.
export function buildHistory(runs: Run[]): HistoryTurn[] {
  const out: HistoryTurn[] = [];
  for (const run of runs) {
    if (run.running) continue;
    const recap = recapText(run);
    if (recap !== null) {
      out.push({ prompt: "Summary of earlier turns", reply: recap, notes: "" });
      continue;
    }
    const prompt = run.prompt.trim();
    const reply = finalReply(run);
    if (!prompt && !reply) continue;
    out.push({ prompt: prompt || "(empty message)", reply, notes: turnNotes(run) });
  }
  return out;
}
