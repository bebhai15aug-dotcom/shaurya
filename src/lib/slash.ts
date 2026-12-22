export interface SlashCommand {
  command: string;
  label: string;
  description: string;
  mode: "" | "init" | "review" | "fix" | "test";
  prompt: string;
  local?:
    | "clear"
    | "undo"
    | "redo"
    | "goal"
    | "compact"
    | "skills"
    | "mcp"
    | "hooks";
}

export const SLASH_COMMANDS: SlashCommand[] = [
  {
    command: "/init",
    label: "Initialize project rules",
    description: "Write SHAURYA.md with the rules an agent must follow",
    mode: "init",
    prompt:
      "Analyze this project and write SHAURYA.md in the project root. Describe the stack, the run and check commands, the folder layout, the code style and the rules an agent must follow.",
  },
  {
    command: "/review",
    label: "Review changes",
    description: "Review the current working tree diff",
    mode: "review",
    prompt: "Review the current working tree changes.",
  },
  {
    command: "/fix",
    label: "Fix a failure",
    description: "Find the cause and make the smallest fix",
    mode: "fix",
    prompt: "Find the cause of the failure described here and make the smallest correct fix.",
  },
  {
    command: "/test",
    label: "Run tests",
    description: "Run the project tests and fix caused failures",
    mode: "test",
    prompt: "Run the project's test command. Fix failures caused by the current change.",
  },
  {
    command: "/compact",
    label: "Compact this chat",
    description: "Replace the older turns with a short recap",
    mode: "",
    prompt: "",
    local: "compact",
  },
  {
    command: "/skills",
    label: "Skills",
    description: "Turn a skill on for this chat",
    mode: "",
    prompt: "",
    local: "skills",
  },
  {
    command: "/mcp",
    label: "MCP servers",
    description: "Show the configured MCP servers and their tools",
    mode: "",
    prompt: "",
    local: "mcp",
  },
  {
    command: "/hooks",
    label: "Hooks",
    description: "Show the hooks that run around a tool call",
    mode: "",
    prompt: "",
    local: "hooks",
  },
  {
    command: "/goal",
    label: "Set the goal",
    description: "Add a definition of done to every message in this chat",
    mode: "",
    prompt: "",
    local: "goal",
  },
  {
    command: "/clear",
    label: "Clear this chat",
    description: "Remove the messages in this tab",
    mode: "",
    prompt: "",
    local: "clear",
  },
  {
    command: "/undo",
    label: "Undo last turn",
    description: "Restore files from the last turn",
    mode: "",
    prompt: "",
    local: "undo",
  },
  {
    command: "/redo",
    label: "Redo last undone turn",
    description: "Put back the files from the last undo",
    mode: "",
    prompt: "",
    local: "redo",
  },
];

export function findSlashCommand(text: string): { command: SlashCommand; rest: string } | null {
  const match = /^\/([a-z]+)(?:\s+([\s\S]*))?$/.exec(text.trim());
  if (!match) return null;
  const command = SLASH_COMMANDS.find((item) => item.command === `/${match[1]}`);
  if (!command) return null;
  return { command, rest: match[2]?.trim() ?? "" };
}
