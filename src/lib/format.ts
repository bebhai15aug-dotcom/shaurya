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
  list_files: "Listed files",
  read_file: "Read file",
  read_files: "Read files",
  edit_file: "Edited file",
  write_file: "Wrote file",
  search_code: "Searched code",
  glob: "Found paths",
  list_directory: "Listed folder",
  run_terminal_command: "Ran command",
  spawn_subagent: "Ran a subagent",
  create_artifact: "Wrote an artifact",
  write_todos: "Wrote todos",
  read_tool_output: "Read tool output",
  ask_user: "Asked user",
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
