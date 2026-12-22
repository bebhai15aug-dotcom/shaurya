import { useMemo } from "react";
import {
  FileCode2,
  GitBranch,
  GitCompare,
  Globe,
  Info,
  ListTree,
  SquareTerminal,
  X,
} from "lucide-react";
import type {
  AgentTab,
  DiffTab,
  EditorTab,
  FileTab,
  GitInfo,
  Run,
  ShellTab,
  TerminalEntry,
  WorkspaceInfo,
} from "../types";
import { BrowserPanel } from "./BrowserPanel";
import { EditorArea } from "./EditorArea";
import { FileTree } from "./FileTree";
import { TerminalPanel } from "./TerminalPanel";

export type PanelTab = "overview" | "files" | "changes" | "terminal" | "browser";

const TABS: { id: PanelTab; label: string; icon: typeof Info }[] = [
  { id: "overview", label: "Overview", icon: Info },
  { id: "files", label: "Files", icon: ListTree },
  { id: "changes", label: "Changes", icon: GitCompare },
  { id: "terminal", label: "Terminal", icon: SquareTerminal },
  { id: "browser", label: "Browser", icon: Globe },
];

interface SidePanelProps {
  tab: PanelTab;
  onTab: (tab: PanelTab) => void;
  onClose: () => void;
  workspace: WorkspaceInfo | null;
  git: GitInfo | null;
  session: AgentTab | null;
  lastRun: Run | null;
  editorTabs: EditorTab[];
  activeEditorKey: string | null;
  editorTab: EditorTab | null;
  saving: boolean;
  editorBusy: boolean;
  onEditorChange: (tab: FileTab, content: string) => void;
  onEditorSave: (tab: FileTab) => void;
  onEditorClose: () => void;
  onEditorAccept: (tab: DiffTab) => void;
  onEditorReject: (tab: DiffTab) => void;
  onEditorUndo: (tab: DiffTab) => void;
  onOpenEditor: (key: string) => void;
  onCloseEditor: (key: string) => void;
  onOpenFile: (path: string) => void;
  onRefreshTree: () => void;
  browserVisible: boolean;
  startUrl: string;
  wide: boolean;
  terminalTabs: ShellTab[];
  activeTerminalId: string;
  terminalEntries: TerminalEntry[];
  terminalRunning: boolean;
  onSelectTerminal: (id: string) => void;
  onNewTerminal: () => void;
  onCloseTerminal: (id: string) => void;
  onClearTerminal: () => void;
}

function changeCounts(tab: EditorTab): { added: number; removed: number } {
  if (tab.kind !== "diff") return { added: 0, removed: 0 };
  const before = tab.before.split("\n").length;
  const after = tab.after.split("\n").length;
  return { added: Math.max(after - before, 0), removed: Math.max(before - after, 0) };
}

export function SidePanel({
  tab,
  onTab,
  onClose,
  workspace,
  git,
  session,
  lastRun,
  editorTabs,
  activeEditorKey,
  editorTab,
  saving,
  editorBusy,
  onEditorChange,
  onEditorSave,
  onEditorClose,
  onEditorAccept,
  onEditorReject,
  onEditorUndo,
  onOpenEditor,
  onCloseEditor,
  onOpenFile,
  onRefreshTree,
  browserVisible,
  startUrl,
  wide,
  terminalTabs,
  activeTerminalId,
  terminalEntries,
  terminalRunning,
  onSelectTerminal,
  onNewTerminal,
  onCloseTerminal,
  onClearTerminal,
}: SidePanelProps) {
  const diffs = useMemo(() => editorTabs.filter((item) => item.kind === "diff"), [editorTabs]);

  return (
    <aside
      className={`flex min-w-[320px] shrink-0 flex-col border-l border-line bg-workspace ${
        wide ? "w-[640px] max-w-[58%]" : "w-[460px] max-w-[52%]"
      }`}
    >
      <div className="flex h-11 shrink-0 items-center gap-1 border-b border-line px-2.5">
        {TABS.map((entry) => {
          const Icon = entry.icon;
          const active = entry.id === tab;
          return (
            <button
              key={entry.id}
              type="button"
              onClick={() => onTab(entry.id)}
              aria-pressed={active}
              className={`focus-ring flex h-7 items-center gap-1.5 rounded-[7px] px-2.5 text-[12px] font-medium transition ${
                active ? "bg-raised text-ink" : "text-muted hover:bg-raised hover:text-ink"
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
          className="focus-ring ml-auto grid h-7 w-7 shrink-0 place-items-center rounded-lg text-muted transition hover:bg-raised hover:text-ink"
          title="Close panel"
        >
          <X className="h-3.5 w-3.5" />
        </button>
      </div>

      {tab === "overview" && (
        <div className="thin-scroll min-h-0 flex-1 overflow-y-auto px-3.5 py-3.5">
          <div className="text-[12px] font-medium text-muted">
            Project
          </div>
          <div className="mt-1.5 rounded-[10px] border border-line bg-panel shadow-card px-3 py-2.5">
            <div className="truncate text-[13px] font-medium text-ink">
              {workspace?.name ?? "No project"}
            </div>
            <div className="mt-0.5 truncate text-[11px] text-faint" title={workspace?.path}>
              {workspace?.path ?? ""}
            </div>
            {git?.is_repo && (
              <div className="mt-2 flex items-center gap-1.5 text-[11px] text-muted">
                <GitBranch className="h-3 w-3 text-faint" />
                <span className="font-mono">{git.branch || "detached"}</span>
                {git.dirty && <span className="h-1 w-1 rounded-full bg-accent" />}
              </div>
            )}
          </div>

          <div className="mt-4 text-[12px] font-medium text-muted">
            This chat
          </div>
          <div className="mt-1.5 rounded-[10px] border border-line bg-panel shadow-card px-3 py-2.5">
            <div className="truncate text-[12px] text-ink">{session?.title ?? "No chat"}</div>
            <div className="mt-1 flex flex-wrap items-center gap-x-2 gap-y-1 text-[11px] text-faint">
              <span>{session?.runs.length ?? 0} turns</span>
              {lastRun?.provider && (
                <>
                  <span>·</span>
                  <span className="truncate">
                    {lastRun.provider}
                    {lastRun.model ? ` / ${lastRun.model}` : ""}
                  </span>
                </>
              )}
              {lastRun?.stats && (
                <>
                  <span>·</span>
                  <span>{lastRun.stats.total_tokens} tokens</span>
                </>
              )}
            </div>
            {session?.worktree && (
              <div className="mt-2 flex items-center gap-1.5 text-[11px] text-accentSoft">
                <GitBranch className="h-3 w-3" />
                <span className="truncate font-mono">{session.worktree.branch}</span>
              </div>
            )}
          </div>

          <div className="mt-4 flex items-center gap-2">
            <span className="text-[12px] font-medium text-muted">
              Changed files
            </span>
            <span className="text-[11px] text-faint">{diffs.length}</span>
          </div>
          {diffs.length === 0 ? (
            <p className="mt-2 text-[11px] leading-relaxed text-faint">
              Files this chat changes will appear here.
            </p>
          ) : (
            <div className="mt-1.5 flex flex-col gap-0.5">
              {diffs.map((entry) => {
                const counts = changeCounts(entry);
                return (
                  <button
                    key={entry.key}
                    type="button"
                    onClick={() => onOpenEditor(entry.key)}
                    className="flex h-7 items-center gap-1.5 rounded-lg px-2 text-left text-[11px] text-muted transition hover:bg-raised hover:text-ink"
                    title={entry.path}
                  >
                    <FileCode2 className="h-3 w-3 shrink-0 text-faint" />
                    <span className="min-w-0 flex-1 truncate font-mono">{entry.path}</span>
                    {counts.added > 0 && <span className="text-[10px] text-ok">+{counts.added}</span>}
                    {counts.removed > 0 && (
                      <span className="text-[10px] text-danger">-{counts.removed}</span>
                    )}
                  </button>
                );
              })}
            </div>
          )}
        </div>
      )}

      {tab === "files" &&
        (editorTab ? (
          <EditorArea
            tab={editorTab}
            saving={saving}
            busy={editorBusy}
            onChange={onEditorChange}
            onSave={onEditorSave}
            onClose={onEditorClose}
            onAccept={onEditorAccept}
            onReject={onEditorReject}
            onUndo={onEditorUndo}
          />
        ) : (
          <FileTree workspace={workspace} onOpenFile={onOpenFile} onRefresh={onRefreshTree} />
        ))}

      {tab === "changes" && (
        <div className="thin-scroll min-h-0 flex-1 overflow-y-auto px-2 py-2">
          {editorTabs.length === 0 ? (
            <p className="px-1.5 py-3 text-[11px] leading-relaxed text-faint">
              No files are open. Changes from this chat appear here.
            </p>
          ) : (
            <div className="flex flex-col gap-0.5">
              {editorTabs.map((entry) => {
                const counts = changeCounts(entry);
                const active = entry.key === activeEditorKey;
                return (
                  <div
                    key={entry.key}
                    className={`group flex h-7 items-center gap-1 rounded-lg pr-1 transition ${
                      active ? "bg-raised" : "hover:bg-raised/60"
                    }`}
                  >
                    <button
                      type="button"
                      onClick={() => onOpenEditor(entry.key)}
                      className="flex min-w-0 flex-1 items-center gap-1.5 px-2 text-left text-[11px] text-muted group-hover:text-ink"
                      title={entry.path}
                    >
                      {entry.kind === "diff" ? (
                        <GitCompare className="h-3 w-3 shrink-0 text-accent/70" />
                      ) : (
                        <FileCode2 className="h-3 w-3 shrink-0 text-faint" />
                      )}
                      <span className="min-w-0 flex-1 truncate font-mono">{entry.path}</span>
                      {counts.added > 0 && <span className="text-[10px] text-ok">+{counts.added}</span>}
                      {counts.removed > 0 && (
                        <span className="text-[10px] text-danger">-{counts.removed}</span>
                      )}
                    </button>
                    <button
                      type="button"
                      onClick={() => onCloseEditor(entry.key)}
                      className="hidden h-5 w-5 shrink-0 place-items-center rounded-lg text-faint hover:bg-hover hover:text-ink group-hover:grid"
                      title="Close tab"
                    >
                      <X className="h-2.5 w-2.5" />
                    </button>
                  </div>
                );
              })}
            </div>
          )}
        </div>
      )}

      {tab === "terminal" && (
        <TerminalPanel
          tabs={terminalTabs}
          activeId={activeTerminalId}
          entries={terminalEntries}
          running={terminalRunning}
          onSelect={onSelectTerminal}
          onNew={onNewTerminal}
          onClose={onCloseTerminal}
          onClear={onClearTerminal}
        />
      )}

      {tab === "browser" && (
        <BrowserPanel
          visible={browserVisible}
          startUrl={startUrl}
          onClose={onClose}
        />
      )}
    </aside>
  );
}
