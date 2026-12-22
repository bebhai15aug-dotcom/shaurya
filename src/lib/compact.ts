import type { ChatItem, Run } from "../types";
import { makeId } from "./format";

/// The longest recap the compacted block keeps.
const MAX_RECAP_CHARS = 2400;

function clip(text: string, max: number): string {
  const flat = text.replace(/\s+/g, " ").trim();
  return flat.length > max ? `${flat.slice(0, max)}…` : flat;
}

/// The last assistant text in a run, or the error when it failed.
function outcome(run: Run): string {
  for (let index = run.items.length - 1; index >= 0; index -= 1) {
    const item = run.items[index];
    if (item.kind === "text" && item.content.trim()) return clip(item.content, 240);
  }
  if (run.error) return clip(run.error, 240);
  return "";
}

function changedFiles(run: Run): string[] {
  const paths: string[] = [];
  for (const item of run.items) {
    if (item.kind === "tool" && item.diff && !paths.includes(item.diff.path)) {
      paths.push(item.diff.path);
    }
  }
  return paths;
}

/// Write a short recap of the older turns and keep the newest few. The chat
/// stays readable and short, and no model call is needed.
export function compactRuns(
  runs: Run[],
  keep = 2,
): { runs: Run[]; removed: number } | null {
  if (runs.length <= keep + 1) return null;

  const older = runs.slice(0, runs.length - keep);
  const kept = runs.slice(runs.length - keep);

  const lines: string[] = [];
  let used = 0;
  for (const run of older) {
    const files = changedFiles(run);
    const line = [
      `- Request: ${clip(run.prompt, 160)}`,
      outcome(run) ? `  Result: ${outcome(run)}` : "",
      files.length > 0 ? `  Files: ${files.slice(0, 6).join(", ")}` : "",
    ]
      .filter(Boolean)
      .join("\n");
    if (used + line.length > MAX_RECAP_CHARS) {
      lines.push(`- ${older.length - lines.length} earlier turns are left out.`);
      break;
    }
    lines.push(line);
    used += line.length;
  }

  const recap: ChatItem = {
    kind: "recap",
    id: makeId("recap"),
    text: lines.join("\n"),
    removed: older.length,
  };

  const recapRun: Run = {
    id: makeId("compact"),
    prompt: "Compact this chat",
    items: [recap],
    running: false,
  };

  return { runs: [recapRun, ...kept], removed: older.length };
}
