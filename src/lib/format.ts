import type { Run, ChatItem } from "../types";

export const SPECIALIST_LABEL: Record<string, string> = {
  context: "Context Finder",
  planner: "Planner",
  editor: "Code Editor",
  reviewer: "Diff Reviewer",
  subagent: "Subagent",
  chat: "Chat",
};

export const TOOL_LABEL: Record<string, string> = {
  list_files: "Listed",
  read_file: "Read",
  read_files: "Read",
  edit_file: "Edited",
  write_file: "Wrote",
  search_code: "Searched",
  glob: "Found",
  list_directory: "Listed",
  run_terminal_command: "Ran",
  spawn_subagent: "Subagent",
  create_artifact: "Wrote",
  write_todos: "Todos",
  read_tool_output: "Read",
  ask_user: "Asked",
  browser_read: "Read page",
  browser_screenshot: "Screenshot",
  web_search: "Searched web",
  read_url: "Read page",
  exit_plan: "Plan",
  end_turn: "Finished",
  freepi_plan: "Plan note",
};

export function toolTarget(_name: string, args: Record<string, unknown>): string {
  if (typeof args.path === "string" && args.path) return args.path;
  if (typeof args.pattern === "string" && args.pattern) return args.pattern;
  if (typeof args.id === "string" && args.id) return args.id;
  if (Array.isArray(args.files)) {
    const names = args.files
      .map((item) =>
        typeof item === "string"
          ? item
          : item && typeof item === "object" && typeof (item as { path?: number | string }).path === "string"
            ? (item as { path: string }).path
            : "",
      )
      .filter(Boolean);
    if (names.length > 0) {
      return names.length > 2 ? `${names.slice(0, 2).join(", ")} +${names.length - 2}` : names.join(", ");
    }
  }
  if (typeof args.query === "string" && args.query) return `“${args.query}”`;
  if (typeof args.command === "string" && args.command) return args.command;
  return "";
}

export function itemSummary(item: ChatItem): string {
  switch (item.kind) {
    case "tool":
      return TOOL_LABEL[item.name] ?? item.name;
    case "step":
      return SPECIALIST_LABEL[item.specialist] ?? item.specialist;
    default:
      return item.kind;
  }
}

export function makeId(prefix: string): string {
  if (typeof crypto !== "undefined" && "randomUUID" in crypto) {
    return `${prefix}-${crypto.randomUUID()}`;
  }
  return `${prefix}-${Date.now()}-${Math.random().toString(16).slice(2)}`;
}

export function appendText(items: ChatItem[], runId: string, delta: string): ChatItem[] {
  const last = items[items.length - 1];
  if (last && last.kind === "text") {
    const next = [...items];
    next[next.length - 1] = { ...last, content: last.content + delta };
    return next;
  }
  return [...items, { kind: "text", id: makeId(`${runId}-text`), content: delta }];
}

/// Drop only the text block that is streaming now, so a provider switch does
/// not erase earlier assistant messages in the same turn.
export function clearText(items: ChatItem[], runId: string): ChatItem[] {
  const index = items.map((item) => item.kind).lastIndexOf("text");
  const kept: ChatItem[] = index === -1 ? items : items.filter((_, i) => i !== index);
  return [...kept, { kind: "text", id: makeId(`${runId}-reset`), content: "" }];
}

export function appendReasoning(items: ChatItem[], runId: string, delta: string): ChatItem[] {
  const last = items[items.length - 1];
  if (last && last.kind === "reasoning") {
    const next = [...items];
    next[next.length - 1] = { ...last, content: last.content + delta };
    return next;
  }
  return [...items, { kind: "reasoning", id: makeId(`${runId}-thinking`), content: delta }];
}

/// Drop the thinking block that is streaming now (a retry starts it again).
export function clearReasoning(items: ChatItem[]): ChatItem[] {
  const index = items.map((item) => item.kind).lastIndexOf("reasoning");
  return index === -1 ? items : items.filter((_, i) => i !== index);
}

export function upsertRun(runs: Run[], id: string, prompt: string): Run[] {
  if (runs.some((run) => run.id === id)) return runs;
  return [
    ...runs,
    {
      id,
      prompt,
      items: [],
      running: true,
    },
  ];
}

export function updateRun(
  runs: Run[],
  id: string,
  prompt: string,
  update: (run: Run) => Run,
): Run[] {
  const exists = runs.some((run) => run.id === id);
  const base = exists ? runs : upsertRun(runs, id, prompt);
  return base.map((run) => (run.id === id ? update(run) : run));
}

export function updateTool(
  items: ChatItem[],
  id: string,
  update: (item: Extract<ChatItem, { kind: "tool" }>) => ChatItem,
): ChatItem[] {
  return items.map((item) =>
    item.kind === "tool" && item.id === id ? update(item) : item,
  );
}

/// A token count the way the status bar shows it: 512, 1.2k, 1.0M.
export function formatTokens(tokens: number): string {
  if (tokens >= 1_000_000) return `${(tokens / 1_000_000).toFixed(1)}M`;
  if (tokens >= 1000) return `${(tokens / 1000).toFixed(1)}k`;
  return String(tokens);
}

/// How full the model's context window was on the last step, 0–100, or null
/// when the provider did not report usage.
export function contextFill(stats?: {
  context_tokens?: number;
  context_used?: number;
}): number | null {
  const window = stats?.context_tokens ?? 0;
  const used = stats?.context_used ?? 0;
  if (window <= 0 || used <= 0) return null;
  return Math.min(100, Math.max(1, Math.round((used / window) * 100)));
}

export function relativeTime(timestamp: number): string {
  if (!timestamp) return "";
  const seconds = Math.max(0, Math.floor((Date.now() - timestamp) / 1000));
  if (seconds < 60) return "now";
  const minutes = Math.floor(seconds / 60);
  if (minutes < 60) return `${minutes}m ago`;
  const hours = Math.floor(minutes / 60);
  if (hours < 24) return `${hours}h ago`;
  const days = Math.floor(hours / 24);
  if (days < 30) return `${days}d ago`;
  return new Date(timestamp).toLocaleDateString();
}

export function providerLine(run: Run): string {
  if (!run.provider) return "";
  return `${run.provider} · ${run.model ?? ""}`.trim();
}
