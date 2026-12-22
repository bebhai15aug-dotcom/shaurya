import { useCallback, useEffect, useState } from "react";
import { invoke } from "@tauri-apps/api/core";
import {
  Check,
  ChevronRight,
  Loader2,
  Plug,
  RefreshCw,
  ScrollText,
  Server,
  Terminal,
  Webhook,
  X,
} from "lucide-react";
import type { HookView, McpServerInfo, Skill } from "../types";

export type SetupTab = "skills" | "mcp" | "hooks";

const TABS: { id: SetupTab; label: string; icon: typeof Plug }[] = [
  { id: "skills", label: "Skills", icon: ScrollText },
  { id: "mcp", label: "MCP", icon: Plug },
  { id: "hooks", label: "Hooks", icon: Webhook },
];

interface AgentSetupModalProps {
  tab: SetupTab;
  onTab: (tab: SetupTab) => void;
  onClose: () => void;
  root: string | null;
  enabledSkills: string[];
  onToggleSkill: (id: string, on: boolean) => void;
}

export function AgentSetupModal({
  tab,
  onTab,
  onClose,
  root,
  enabledSkills,
  onToggleSkill,
}: AgentSetupModalProps) {
  const [skills, setSkills] = useState<Skill[] | null>(null);
  const [servers, setServers] = useState<McpServerInfo[] | null>(null);
  const [mcpBusy, setMcpBusy] = useState(false);
  const [hooks, setHooks] = useState<HookView | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [openSkill, setOpenSkill] = useState<string | null>(null);

  const loadSkills = useCallback(async () => {
    try {
      setSkills(await invoke<Skill[]>("list_skills", { root }));
    } catch (caught) {
      setError(String(caught));
      setSkills([]);
    }
  }, [root]);

  const loadHooks = useCallback(async () => {
    try {
      setHooks(await invoke<HookView>("list_hooks", { root }));
    } catch (caught) {
      setError(String(caught));
    }
  }, [root]);

  const loadMcp = useCallback(async () => {
    setMcpBusy(true);
    setError(null);
    try {
      setServers(await invoke<McpServerInfo[]>("list_mcp_servers", { root }));
    } catch (caught) {
      setError(String(caught));
      setServers([]);
    } finally {
      setMcpBusy(false);
    }
  }, [root]);

  useEffect(() => {
    void loadSkills();
    void loadHooks();
  }, [loadSkills, loadHooks]);

  useEffect(() => {
    if (tab === "mcp" && servers === null && !mcpBusy) void loadMcp();
  }, [tab, servers, mcpBusy, loadMcp]);

  return (
    <div
      className="fixed inset-0 z-50 flex items-center justify-center bg-black/25 p-5 backdrop-blur-[2px]"
      onMouseDown={(event) => {
        if (event.target === event.currentTarget) onClose();
      }}
    >
      <div className="slide-up flex max-h-[84vh] w-full max-w-[680px] flex-col overflow-hidden rounded-[10px] border border-line bg-panel shadow-pop">
        <div className="flex shrink-0 items-center gap-1 border-b border-line px-4 py-2.5">
          {TABS.map((entry) => {
            const Icon = entry.icon;
            const active = entry.id === tab;
            return (
              <button
                key={entry.id}
                type="button"
                onClick={() => onTab(entry.id)}
                aria-pressed={active}
                className={`focus-ring flex h-7 items-center gap-1.5 rounded-lg px-2.5 text-[11px] font-medium transition ${
                  active ? "bg-raised text-ink" : "text-faint hover:bg-raised/70 hover:text-ink"
                }`}
              >
                <Icon className="h-3 w-3" />
                {entry.label}
              </button>
            );
          })}
          <button
            type="button"
            onClick={onClose}
            className="focus-ring ml-auto grid h-7 w-7 place-items-center rounded-lg text-faint transition hover:bg-raised hover:text-ink"
            title="Close"
          >
            <X className="h-4 w-4" />
          </button>
        </div>

        <div className="thin-scroll min-h-0 flex-1 overflow-y-auto px-4 py-3">
          {error && (
            <div className="mb-2 rounded-lg border border-danger/20 bg-danger/[0.06] px-3 py-2 text-[11px] leading-relaxed text-danger">
              {error}
            </div>
          )}

          {tab === "skills" && (
            <div>
              <div className="mb-2 flex items-center gap-2">
                <p className="min-w-0 flex-1 text-[11px] leading-relaxed text-faint">
                  Skills are folders with a SKILL.md file in <span className="font-mono">~/.agents/skills</span>{" "}
                  or <span className="font-mono">.agents/skills</span> in this project. A skill
                  that is on is added to every message in this chat.
                </p>
                <button
                  type="button"
                  onClick={() => void loadSkills()}
                  className="focus-ring flex h-6 shrink-0 items-center gap-1.5 rounded-lg border border-line px-2 text-[11px] text-muted transition hover:text-ink"
                >
                  <RefreshCw className="h-3 w-3" />
                  Refresh
                </button>
              </div>

              {skills === null ? (
                <div className="flex items-center gap-2 px-1 py-4 text-[11px] text-faint">
                  <Loader2 className="h-3 w-3 animate-spin" />
                  Reading skills
                </div>
              ) : skills.length === 0 ? (
                <p className="px-1 py-4 text-[11px] leading-relaxed text-faint">
                  No skills found. Add a folder with a SKILL.md file, then press Refresh.
                </p>
              ) : (
                <div className="flex flex-col gap-1">
                  {skills.map((skill) => {
                    const on = enabledSkills.includes(skill.id);
                    const expanded = openSkill === skill.id;
                    return (
                      <div
                        key={`${skill.source}:${skill.id}`}
                        className="rounded-[10px] border border-line bg-panel px-2.5 py-2"
                      >
                        <div className="flex items-center gap-2">
                          <button
                            type="button"
                            onClick={() => onToggleSkill(skill.id, !on)}
                            title={on ? "On for this chat" : "Off for this chat"}
                            className={`focus-ring grid h-5 w-5 shrink-0 place-items-center rounded-md border transition ${
                              on
                                ? "border-accent/60 bg-accent/15 text-accent"
                                : "border-lineStrong text-transparent hover:border-lineStrong"
                            }`}
                          >
                            <Check className="h-3 w-3" />
                          </button>
                          <button
                            type="button"
                            onClick={() => setOpenSkill(expanded ? null : skill.id)}
                            className="flex min-w-0 flex-1 items-center gap-1.5 text-left"
                          >
                            <ChevronRight
                              className={`h-3 w-3 shrink-0 text-faint transition-transform ${
                                expanded ? "rotate-90" : ""
                              }`}
                            />
                            <span className="truncate text-[12px] text-ink/90">{skill.name}</span>
                            <span className="shrink-0 rounded-full border border-line px-1.5 text-[10px] text-faint">
                              {skill.source}
                            </span>
                          </button>
                        </div>
                        {skill.description && (
                          <p className="mt-1 pl-9 text-[11px] leading-relaxed text-muted">
                            {skill.description}
                          </p>
                        )}
                        {expanded && (
                          <div className="mt-1.5 pl-9">
                            <div className="truncate font-mono text-[10px] text-faint" title={skill.path}>
                              {skill.path}
                            </div>
                            <pre className="selectable mt-1 max-h-48 overflow-auto whitespace-pre-wrap rounded-lg bg-surface-2 p-2 font-mono text-[11px] leading-relaxed text-faint">
                              {skill.body}
                            </pre>
                          </div>
                        )}
                      </div>
                    );
                  })}
                </div>
              )}
            </div>
          )}

          {tab === "mcp" && (
            <div>
              <div className="mb-2 flex items-center gap-2">
                <p className="min-w-0 flex-1 text-[11px] leading-relaxed text-faint">
                  MCP servers come from <span className="font-mono">~/.agents/mcp.json</span> and{" "}
                  <span className="font-mono">.mcp.json</span> in the project. Shaurya starts
                  each server and lists its tools for the agent.
                </p>
                <button
                  type="button"
                  onClick={() => void loadMcp()}
                  disabled={mcpBusy}
                  className="focus-ring flex h-6 shrink-0 items-center gap-1.5 rounded-lg border border-line px-2 text-[11px] text-muted transition hover:text-ink disabled:opacity-50"
                >
                  {mcpBusy ? (
                    <Loader2 className="h-3 w-3 animate-spin" />
                  ) : (
                    <RefreshCw className="h-3 w-3" />
                  )}
                  {mcpBusy ? "Connecting" : "Refresh"}
                </button>
              </div>

              {servers === null || mcpBusy ? (
                <div className="flex items-center gap-2 px-1 py-4 text-[11px] text-faint">
                  <Loader2 className="h-3 w-3 animate-spin" />
                  Connecting to MCP servers
                </div>
              ) : servers.length === 0 ? (
                <p className="px-1 py-4 text-[11px] leading-relaxed text-faint">
                  No MCP servers are configured. Add one to{" "}
                  <span className="font-mono">~/.agents/mcp.json</span>, then press Refresh.
                </p>
              ) : (
                <div className="flex flex-col gap-1.5">
                  {servers.map((server) => (
                    <div
                      key={server.name}
                      className="rounded-[10px] border border-line bg-panel px-2.5 py-2"
                    >
                      <div className="flex items-center gap-2">
                        <Server className="h-3 w-3 shrink-0 text-faint" />
                        <span className="truncate text-[12px] text-ink/90">{server.name}</span>
                        <span className="shrink-0 rounded-full border border-line px-1.5 text-[10px] text-faint">
                          {server.source}
                        </span>
                        <span className="ml-auto shrink-0 text-[11px] text-faint">
                          {server.error ? "failed" : `${server.tools.length} tools`}
                        </span>
                      </div>
                      <div className="mt-0.5 truncate pl-5 font-mono text-[10px] text-faint">
                        {server.command}
                      </div>
                      {server.error ? (
                        <p className="mt-1 pl-5 text-[11px] leading-relaxed text-danger">
                          {server.error}
                        </p>
                      ) : (
                        <div className="mt-1 flex flex-wrap gap-1 pl-5">
                          {server.tools.map((tool) => (
                            <span
                              key={tool.name}
                              title={tool.description}
                              className="rounded-md border border-line px-1.5 py-0.5 font-mono text-[10px] text-muted"
                            >
                              {tool.name}
                            </span>
                          ))}
                        </div>
                      )}
                    </div>
                  ))}
                </div>
              )}
            </div>
          )}

          {tab === "hooks" && (
            <div>
              <p className="mb-2 text-[11px] leading-relaxed text-faint">
                Hooks are shell commands that run around a tool call. A{" "}
                <span className="font-mono">before_tool</span> hook that exits with a code
                other than 0 stops the tool.
              </p>
              <div className="mb-2 rounded-lg border border-line bg-surface-2 px-2.5 py-1.5">
                <div className="text-[10px] uppercase tracking-[0.09em] text-faint">File</div>
                <div className="selectable truncate font-mono text-[11px] text-muted">
                  {hooks?.path || "No hooks file. Create .shaurya/hooks.json in the project."}
                </div>
              </div>
              {[
                { key: "before_tool" as const, label: "Before a tool", icon: Terminal },
                { key: "after_tool" as const, label: "After a tool", icon: Check },
                { key: "turn_end" as const, label: "End of a turn", icon: ScrollText },
              ].map((section) => {
                const Icon = section.icon;
                const commands = hooks?.[section.key] ?? [];
                return (
                  <div key={section.key} className="mt-2">
                    <div className="mb-1 flex items-center gap-1.5 text-[11px] font-medium text-ink/85">
                      <Icon className="h-3 w-3 text-faint" />
                      {section.label}
                      <span className="text-faint">{commands.length}</span>
                    </div>
                    {commands.length === 0 ? (
                      <p className="pl-4.5 text-[11px] text-faint">None</p>
                    ) : (
                      <div className="flex flex-col gap-1">
                        {commands.map((command, index) => (
                          <code
                            key={`${section.key}-${index}`}
                            className="selectable block truncate rounded-md bg-surface-2 px-2 py-1 font-mono text-[11px] text-muted"
                            title={command}
                          >
                            {command}
                          </code>
                        ))}
                      </div>
                    )}
                  </div>
                );
              })}
            </div>
          )}
        </div>

        <div className="flex shrink-0 items-center justify-between border-t border-line px-4 py-2.5">
          <span className="truncate text-[11px] text-faint">
            {tab === "skills"
              ? `${enabledSkills.length} on for this chat`
              : tab === "mcp"
                ? "Tools are added to the agent when a chat starts"
                : "Hooks run in the project folder"}
          </span>
          <button
            type="button"
            onClick={onClose}
            className="focus-ring rounded-lg bg-accent px-3 py-1.5 text-[12px] font-medium text-white transition hover:bg-accentHover"
          >
            Done
          </button>
        </div>
      </div>
    </div>
  );
}
