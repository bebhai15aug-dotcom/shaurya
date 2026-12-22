import { useEffect, useMemo, useRef, useState } from "react";
import { FileCode2, MessageSquare, Search } from "lucide-react";
import type { AgentTab, ContextPath, SessionSummary } from "../types";
import type { ChatMeta } from "../lib/chatMeta";

interface CommandPaletteProps {
  open: boolean;
  sessions: SessionSummary[];
  openTabs: AgentTab[];
  files: ContextPath[];
  chatMeta: Record<string, ChatMeta>;
  onClose: () => void;
  onOpenChat: (id: string) => void;
  onOpenFile: (path: string) => void;
}

interface Entry {
  key: string;
  kind: "chat" | "file";
  id: string;
  label: string;
  hint: string;
}

export function CommandPalette({
  open,
  sessions,
  openTabs,
  files,
  chatMeta,
  onClose,
  onOpenChat,
  onOpenFile,
}: CommandPaletteProps) {
  const [query, setQuery] = useState("");
  const [highlight, setHighlight] = useState(0);
  const inputRef = useRef<HTMLInputElement>(null);

  useEffect(() => {
    if (!open) return;
    setQuery("");
    setHighlight(0);
    requestAnimationFrame(() => inputRef.current?.focus());
  }, [open]);

  const entries = useMemo(() => {
    const chats = new Map<string, Entry>();
    for (const session of sessions) {
      if (session.runs === 0) continue;
      chats.set(session.id, {
        key: `chat:${session.id}`,
        kind: "chat",
        id: session.id,
        label: chatMeta[session.id]?.title ?? session.title,
        hint: session.root,
      });
    }
    for (const tab of openTabs) {
      if (tab.runs.length === 0 && !tab.runningId) continue;
      chats.set(tab.id, {
        key: `chat:${tab.id}`,
        kind: "chat",
        id: tab.id,
        label: chatMeta[tab.id]?.title ?? tab.title,
        hint: tab.root,
      });
    }

    const needle = query.trim().toLowerCase();
    const chatItems = [...chats.values()]
      .filter((entry) => !needle || entry.label.toLowerCase().includes(needle))
      .slice(0, 8);
    const fileItems = needle
      ? files
          .filter((entry) => entry.path.toLowerCase().includes(needle))
          .slice(0, 10)
          .map<Entry>((entry) => ({
            key: `file:${entry.path}`,
            kind: "file",
            id: entry.path,
            label: entry.path,
            hint: entry.isDir ? "folder" : "file",
          }))
      : [];

    return [...chatItems, ...fileItems];
  }, [sessions, openTabs, files, chatMeta, query]);

  useEffect(() => {
    setHighlight((value) => Math.min(value, Math.max(entries.length - 1, 0)));
  }, [entries.length]);

  if (!open) return null;

  const choose = (entry: Entry) => {
    if (entry.kind === "chat") onOpenChat(entry.id);
    else onOpenFile(entry.id);
  };

  return (
    <div className="fixed inset-0 z-[70] flex justify-center bg-black/45 px-6 pt-[12vh]" onClick={onClose}>
      <div
        className="h-fit w-full max-w-[520px] overflow-hidden rounded-[10px] border border-line bg-panel shadow-pop"
        onClick={(event) => event.stopPropagation()}
      >
        <div className="flex h-10 items-center gap-2 border-b border-line px-3">
          <Search className="h-3.5 w-3.5 shrink-0 text-faint" />
          <input
            ref={inputRef}
            value={query}
            onChange={(event) => {
              setQuery(event.target.value);
              setHighlight(0);
            }}
            onKeyDown={(event) => {
              if (event.key === "Escape") {
                event.preventDefault();
                onClose();
                return;
              }
              if (event.key === "ArrowDown") {
                event.preventDefault();
                setHighlight((value) => (entries.length === 0 ? 0 : (value + 1) % entries.length));
                return;
              }
              if (event.key === "ArrowUp") {
                event.preventDefault();
                setHighlight((value) =>
                  entries.length === 0 ? 0 : (value - 1 + entries.length) % entries.length,
                );
                return;
              }
              if (event.key === "Enter" && entries[highlight]) {
                event.preventDefault();
                choose(entries[highlight]);
              }
            }}
            placeholder="Search chats and files"
            spellCheck={false}
            className="h-full w-full bg-transparent text-[13px] text-ink outline-none placeholder:text-faint"
          />
          <span className="shrink-0 rounded-lg border border-line px-1.5 py-0.5 text-[10px] text-faint">
            esc
          </span>
        </div>

        <div className="thin-scroll max-h-[52vh] overflow-y-auto p-1.5">
          {entries.length === 0 ? (
            <div className="px-2 py-6 text-center text-[11px] text-faint">
              No chats or files match.
            </div>
          ) : (
            entries.map((entry, index) => (
              <button
                key={entry.key}
                type="button"
                onMouseEnter={() => setHighlight(index)}
                onClick={() => choose(entry)}
                className={`flex h-8 w-full items-center gap-2 rounded-lg px-2 text-left transition ${
                  index === highlight ? "bg-surface-2 text-ink" : "text-muted hover:bg-surface-2"
                }`}
              >
                {entry.kind === "chat" ? (
                  <MessageSquare className="h-3 w-3 shrink-0 text-faint" />
                ) : (
                  <FileCode2 className="h-3 w-3 shrink-0 text-faint" />
                )}
                <span className="min-w-0 flex-1 truncate text-[13px]">{entry.label}</span>
                <span className="max-w-[45%] shrink-0 truncate text-[10px] text-faint">
                  {entry.kind === "chat" ? "chat" : entry.hint}
                </span>
              </button>
            ))
          )}
        </div>
      </div>
    </div>
  );
}
