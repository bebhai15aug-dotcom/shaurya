import { useEffect, useRef } from "react";
import { Plus, Terminal, X } from "lucide-react";
import type { ShellTab, TerminalEntry } from "../types";
import { XTermView } from "./XTermView";

interface TerminalPanelProps {
  tabs: ShellTab[];
  activeId: string;
  entries: TerminalEntry[];
  running: boolean;
  onSelect: (id: string) => void;
  onNew: () => void;
  onClose: (id: string) => void;
  onClear: () => void;
}

/// The terminal lives in the side panel, so the chat stays visible while a
/// command runs. Each shell keeps its own session.
export function TerminalPanel({
  tabs,
  activeId,
  entries,
  running,
  onSelect,
  onNew,
  onClose,
  onClear,
}: TerminalPanelProps) {
  const scrollRef = useRef<HTMLDivElement>(null);
  const activeTab = tabs.find((tab) => tab.id === activeId) ?? tabs[0];

  useEffect(() => {
    const element = scrollRef.current;
    if (element) element.scrollTop = element.scrollHeight;
  }, [entries, activeId]);

  return (
    <div className="flex min-h-0 flex-1 flex-col">
      <div className="flex h-8 shrink-0 items-center gap-0.5 border-b border-line px-1.5">
        <div className="flex min-w-0 flex-1 items-center gap-0.5 overflow-x-auto hide-scrollbar">
          {tabs.map((tab) => {
            const active = activeTab?.id === tab.id;
            return (
              <div
                key={tab.id}
                className={`group flex h-6 shrink-0 items-center gap-0.5 rounded-lg pl-2 pr-1 text-[11px] transition ${
                  active ? "bg-raised text-ink" : "text-faint hover:bg-raised/60 hover:text-muted"
                }`}
              >
                <button
                  type="button"
                  onClick={() => onSelect(tab.id)}
                  className="flex items-center gap-1.5"
                  title={tab.kind === "shell" ? tab.cwd : "Output of agent commands"}
                >
                  {tab.kind === "shell" ? (
                    <span className="h-1.5 w-1.5 rounded-full bg-accent/70" />
                  ) : (
                    <Terminal className="h-3 w-3 text-faint" />
                  )}
                  {tab.title}
                </button>
                {tab.kind === "shell" && (
                  <button
                    type="button"
                    onClick={() => onClose(tab.id)}
                    className="hidden h-4 w-4 place-items-center rounded-md text-faint hover:bg-hover hover:text-ink group-hover:grid"
                    title="Close terminal"
                  >
                    <X className="h-2.5 w-2.5" />
                  </button>
                )}
              </div>
            );
          })}
        </div>
        {activeTab?.kind === "agent" && entries.length > 0 && (
          <button
            type="button"
            onClick={onClear}
            className="shrink-0 rounded-md px-1.5 py-0.5 text-[11px] text-faint transition hover:text-ink"
          >
            Clear
          </button>
        )}
        <button
          type="button"
          onClick={onNew}
          className="focus-ring grid h-6 w-6 shrink-0 place-items-center rounded-lg text-faint transition hover:bg-raised hover:text-ink"
          title="New zsh terminal"
        >
          <Plus className="h-3 w-3" />
        </button>
      </div>

      <div className="min-h-0 flex-1">
        {tabs.map((tab) =>
          tab.kind === "shell" ? (
            <div key={tab.id} className={activeTab?.id === tab.id ? "h-full" : "hidden"}>
              <XTermView id={tab.id} cwd={tab.cwd} visible={activeTab?.id === tab.id} />
            </div>
          ) : null,
        )}

        {activeTab?.kind === "agent" && (
          <div
            ref={scrollRef}
            className="selectable h-full overflow-y-auto px-3 py-2 font-mono text-[11px] leading-[1.6]"
          >
            {entries.length === 0 ? (
              <div className="text-[11px] leading-relaxed text-faint">
                Command output from the agent appears here. Use + for an interactive zsh
                terminal.
              </div>
            ) : (
              entries.map((entry) => (
                <div
                  key={entry.id}
                  className={
                    entry.stream === "stderr"
                      ? "whitespace-pre-wrap text-danger"
                      : entry.stream === "meta"
                        ? "whitespace-pre-wrap text-faint"
                        : "whitespace-pre-wrap text-muted"
                  }
                >
                  {entry.text || " "}
                </div>
              ))
            )}
          </div>
        )}
      </div>

      <div className="flex h-6 shrink-0 items-center gap-2 border-t border-line px-2.5 text-[11px] text-faint">
        {running ? (
          <span className="flex items-center gap-1.5 text-accentSoft">
            <span className="h-1.5 w-1.5 animate-pulseSoft rounded-full bg-accent" />
            Running
          </span>
        ) : (
          <span>{activeTab?.kind === "shell" ? "zsh" : "Agent output"}</span>
        )}
        <span className="ml-auto truncate font-mono text-faint/70" title={activeTab?.cwd}>
          {activeTab?.kind === "shell" ? activeTab.cwd : ""}
        </span>
      </div>
    </div>
  );
}
