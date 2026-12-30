import { useState } from "react";
import type { MouseEvent as ReactMouseEvent } from "react";
import {
  AlignLeft,
  Archive,
  ArchiveRestore,
  Check,
  ChevronDown,
  FolderPlus,
  GitFork,
  GitMerge,
  Loader2,
  PanelLeft,
  PanelRight,
  Plus,
  SquareTerminal,
  FolderOpen,
  Trash2,
  X,
} from "lucide-react";
import { getCurrentWindow } from "@tauri-apps/api/window";
import type { AgentTab, Project } from "../types";

/// Move the window from any empty part of the header. Buttons, menus and
/// inputs keep their normal clicks.
function beginWindowDrag(event: ReactMouseEvent<HTMLElement>) {
  if (event.button !== 0) return;
  const target = event.target as HTMLElement | null;
  if (target?.closest("button, a, input, select, textarea, [data-no-drag]")) return;
  try {
    void getCurrentWindow().startDragging().catch(() => undefined);
  } catch {
    // The browser preview has no desktop window.
  }
}

interface HeaderProps {
  workspaceName?: string;
  projectPath?: string;
  running: boolean;
  tabs: AgentTab[];
  activeId: string;
  projects: Project[];
  sidebarOpen: boolean;
  editorActive: boolean;
  terminalOpen: boolean;
  panelOpen: boolean;
  plan: boolean;
  canIsolate: boolean;
  merging: boolean;
  onPlanChange: (value: boolean) => void;
  onCreateWorktree: () => void;
  onRemoveWorktree: () => void;
  onMerge: () => void;
  onSelectTab: (id: string) => void;
  onNewTab: () => void;
  onCloseTab: (id: string) => void;
  onOpenFolder: () => void;
  onOpenProject: (path: string) => void;
  onArchiveProject: (path: string, archived: boolean) => void;
  onRemoveProject: (path: string) => void;
  onCloseProject: () => void;
  onToggleSidebar: () => void;
  onToggleEditor: () => void;
  onToggleTerminal: () => void;
  onOpenOverview: () => void;
  onTogglePanel: () => void;
}

function IconButton({
  active,
  label,
  onClick,
  children,
}: {
  active: boolean;
  label: string;
  onClick: () => void;
  children: React.ReactNode;
}) {
  return (
    <button
      type="button"
      onClick={onClick}
      aria-label={label}
      aria-pressed={active}
      title={label}
      className={`focus-ring no-drag grid h-9 w-9 place-items-center rounded-full transition ${
        active
          ? "bg-white text-ink shadow-float ring-1 ring-black/[0.04]"
          : "text-muted hover:bg-white/70 hover:text-ink"
      }`}
    >
      {children}
    </button>
  );
}

export function Header({
  workspaceName,
  projectPath,
  running,
  tabs,
  activeId,
  projects,
  sidebarOpen,
  terminalOpen,
  panelOpen,
  plan,
  canIsolate,
  merging,
  onPlanChange,
  onCreateWorktree,
  onRemoveWorktree,
  onMerge,
  onSelectTab,
  onNewTab,
  onCloseTab,
  onOpenFolder,
  onOpenProject,
  onArchiveProject,
  onRemoveProject,
  onCloseProject,
  onToggleSidebar,
  onToggleEditor,
  onToggleTerminal,
  onOpenOverview,
  onTogglePanel,
}: HeaderProps) {
  const activeTab = tabs.find((tab) => tab.id === activeId) ?? null;
  const worktreeBranch = activeTab?.worktree?.branch ?? null;
  const [menuOpen, setMenuOpen] = useState(false);

  const activeProjects = projects
    .filter((project) => !project.archived)
    .sort((left, right) => right.opened_at - left.opened_at);
  const archivedProjects = projects.filter((project) => project.archived);
  const chatTabs = tabs.filter((tab) => tab.runs.length > 0 || Boolean(tab.runningId));
  const title = activeTab?.title || workspaceName || "New chat";

  return (
    <header
      onMouseDown={beginWindowDrag}
      className={`relative z-30 flex h-12 shrink-0 items-center bg-shell pr-3.5 transition-[padding] ${
        sidebarOpen ? "pl-[52px]" : "pl-[88px]"
      }`}
    >
      <div
        className={`no-drag flex shrink-0 items-center justify-end gap-2 pr-2 transition-all ${
          sidebarOpen ? "w-[256px]" : "w-[160px]"
        }`}
      >
        <button
          type="button"
          onClick={onToggleSidebar}
          aria-label={sidebarOpen ? "Collapse left sidebar" : "Expand left sidebar"}
          title={sidebarOpen ? "Collapse left sidebar" : "Expand left sidebar"}
          className="focus-ring grid h-9 w-9 place-items-center rounded-full text-muted transition hover:bg-white/70 hover:text-ink"
        >
          <PanelLeft className="h-4 w-4" />
        </button>

        <div
          className="flex h-8 shrink-0 items-center gap-0.5 rounded-full bg-white/80 p-1 shadow-float ring-1 ring-black/[0.04]"
          role="group"
          aria-label="Mode"
        >
          <button
            type="button"
            onClick={() => onPlanChange(false)}
            aria-pressed={!plan}
            className={`focus-ring h-6 rounded-full px-3 text-[12px] font-medium transition ${
              !plan ? "bg-accent text-white shadow-glow" : "text-muted hover:text-ink"
            }`}
          >
            Code
          </button>
          <button
            type="button"
            onClick={() => onPlanChange(true)}
            aria-pressed={plan}
            title="Chat in read-only Plan mode"
            className={`focus-ring h-6 rounded-full px-3 text-[12px] font-medium transition ${
              plan ? "bg-accent text-white shadow-glow" : "text-muted hover:text-ink"
            }`}
          >
            Chat
          </button>
        </div>
      </div>

      <div className="flex min-w-0 flex-1 items-center gap-1">
        <div className="relative min-w-0">
          <button
            type="button"
            onClick={() => setMenuOpen((value) => !value)}
            title={projectPath ? `Project: ${projectPath}` : "Open a project"}
            className="focus-ring flex h-9 max-w-[560px] items-center gap-1.5 rounded-full px-2 text-[14px] text-ink transition hover:bg-white/70"
          >
            <span className="grid h-6 w-6 shrink-0 place-items-center rounded-[7px] bg-white text-muted shadow-float ring-1 ring-black/[0.04]">
              <FolderOpen className="h-3.5 w-3.5" />
            </span>
            {workspaceName && (
              <>
                <span className="shrink-0 text-[13px] text-muted">{workspaceName}</span>
                <span className="shrink-0 text-[13px] text-faint">›</span>
              </>
            )}
            <span className="truncate font-medium">{title}</span>
            <ChevronDown className="h-3 w-3 shrink-0 text-muted" />
          </button>

          {menuOpen && (
            <>
              <div className="fixed inset-0 z-30" onClick={() => setMenuOpen(false)} />
              <div className="slide-up absolute left-0 top-[calc(100%+6px)] z-40 w-[320px] rounded-[10px] border border-line bg-panel p-1.5 shadow-pop">
                <div className="flex h-7 items-center gap-2 px-2">
                  <span className="text-[11px] font-semibold text-muted">Chats</span>
                  <button
                    type="button"
                    onClick={() => {
                      setMenuOpen(false);
                      onNewTab();
                    }}
                    className="focus-ring ml-auto flex h-6 items-center gap-1 rounded-lg px-1.5 text-[12px] text-muted transition hover:bg-raised hover:text-ink"
                  >
                    <Plus className="h-3 w-3" />
                    New chat
                  </button>
                </div>
                {chatTabs.length === 0 ? (
                  <div className="px-2 py-1.5 text-[12px] text-faint">No open chats.</div>
                ) : (
                  chatTabs.map((tab) => (
                    <div
                      key={tab.id}
                      className={`group flex items-center gap-1 rounded-[7px] pr-1 transition ${
                        tab.id === activeId ? "bg-selected" : "hover:bg-raised"
                      }`}
                    >
                      <button
                        type="button"
                        onClick={() => {
                          setMenuOpen(false);
                          onSelectTab(tab.id);
                        }}
                        className="flex min-w-0 flex-1 items-center gap-2 px-2 py-1.5 text-left text-[13px] text-ink"
                        title={tab.worktree ? `${tab.title} · ${tab.worktree.branch}` : tab.title}
                      >
                        {tab.runningId ? (
                          <Loader2 className="h-3 w-3 shrink-0 animate-spin text-accent" />
                        ) : tab.worktree ? (
                          <GitFork className="h-3 w-3 shrink-0 text-accent" />
                        ) : (
                          <span className="h-1.5 w-1.5 shrink-0 rounded-full bg-lineStrong" />
                        )}
                        <span className="truncate">{tab.title}</span>
                      </button>
                      <button
                        type="button"
                        onClick={() => onCloseTab(tab.id)}
                        className="hidden h-5 w-5 shrink-0 place-items-center rounded-md text-faint hover:bg-raised hover:text-ink group-hover:grid"
                        title="Close chat"
                      >
                        <X className="h-3 w-3" />
                      </button>
                    </div>
                  ))
                )}

                <div className="my-1 border-t border-line" />

                <div className="flex h-7 items-center gap-2 px-2">
                  <span className="text-[11px] font-semibold text-muted">Projects</span>
                  <button
                    type="button"
                    onClick={() => {
                      setMenuOpen(false);
                      onOpenFolder();
                    }}
                    className="focus-ring ml-auto flex h-6 items-center gap-1 rounded-lg px-1.5 text-[12px] text-muted transition hover:bg-raised hover:text-ink"
                  >
                    <FolderPlus className="h-3 w-3" />
                    Add
                  </button>
                </div>

                <div className="thin-scroll max-h-[240px] overflow-y-auto">
                  {activeProjects.length === 0 && (
                    <div className="px-2 py-2 text-[12px] leading-relaxed text-faint">
                      No projects yet. Add a folder to start.
                    </div>
                  )}
                  {activeProjects.map((project) => {
                    const current = project.path === projectPath;
                    return (
                      <div
                        key={project.path}
                        className={`group flex items-center gap-1 rounded-[7px] pr-1 transition ${
                          current ? "bg-selected" : "hover:bg-raised"
                        }`}
                      >
                        <button
                          type="button"
                          onClick={() => {
                            setMenuOpen(false);
                            onOpenProject(project.path);
                          }}
                          className="flex min-w-0 flex-1 items-center gap-2 px-2 py-1.5 text-left text-[13px] text-ink"
                          title={project.path}
                        >
                          <span className="w-3 shrink-0">
                            {current && <Check className="h-3 w-3 text-accent" />}
                          </span>
                          <span className="truncate">{project.name}</span>
                        </button>
                        <button
                          type="button"
                          onClick={() => onArchiveProject(project.path, true)}
                          className="hidden h-5 w-5 shrink-0 place-items-center rounded-md text-faint hover:bg-raised hover:text-ink group-hover:grid"
                          title="Archive project"
                        >
                          <Archive className="h-3 w-3" />
                        </button>
                        <button
                          type="button"
                          onClick={() => onRemoveProject(project.path)}
                          className="hidden h-5 w-5 shrink-0 place-items-center rounded-md text-faint hover:bg-raised hover:text-danger group-hover:grid"
                          title="Remove from the list"
                        >
                          <Trash2 className="h-3 w-3" />
                        </button>
                      </div>
                    );
                  })}

                  {archivedProjects.length > 0 && (
                    <>
                      <div className="mt-1 px-2 pb-1 pt-2 text-[11px] font-medium text-faint">
                        Archived
                      </div>
                      {archivedProjects.map((project) => (
                        <div
                          key={project.path}
                          className="group flex items-center gap-1 rounded-[7px] pr-1 transition hover:bg-raised"
                        >
                          <button
                            type="button"
                            onClick={() => {
                              setMenuOpen(false);
                              onOpenProject(project.path);
                            }}
                            className="flex min-w-0 flex-1 items-center gap-2 px-2 py-1.5 text-left text-[13px] text-muted"
                            title={project.path}
                          >
                            <span className="w-3 shrink-0" />
                            <span className="truncate">{project.name}</span>
                          </button>
                          <button
                            type="button"
                            onClick={() => onArchiveProject(project.path, false)}
                            className="hidden h-5 w-5 shrink-0 place-items-center rounded-md text-faint hover:bg-raised hover:text-ink group-hover:grid"
                            title="Restore project"
                          >
                            <ArchiveRestore className="h-3 w-3" />
                          </button>
                          <button
                            type="button"
                            onClick={() => onRemoveProject(project.path)}
                            className="hidden h-5 w-5 shrink-0 place-items-center rounded-md text-faint hover:bg-raised hover:text-danger group-hover:grid"
                            title="Remove from the list"
                          >
                            <Trash2 className="h-3 w-3" />
                          </button>
                        </div>
                      ))}
                    </>
                  )}
                </div>

                {projectPath && (
                  <>
                    <div className="my-1 border-t border-line" />
                    <button
                      type="button"
                      onClick={() => {
                        setMenuOpen(false);
                        onCloseProject();
                      }}
                      className="flex h-7 w-full items-center rounded-[7px] px-2 text-left text-[13px] text-muted transition hover:bg-raised hover:text-ink"
                    >
                      Close project
                    </button>
                  </>
                )}
              </div>
            </>
          )}
        </div>

        <div className="ml-auto flex shrink-0 items-center gap-1">
          {running && (
            <span className="hidden h-6 items-center gap-1.5 rounded-full bg-accent/10 px-2.5 text-[11px] text-accentSoft lg:flex">
              <span className="h-1.5 w-1.5 animate-pulseSoft rounded-full bg-accent" />
              Working
            </span>
          )}

          {worktreeBranch ? (
            <>
              <span className="hidden h-6 max-w-[150px] items-center gap-1.5 rounded-lg border border-accent/30 bg-accent/10 px-2 text-[11px] text-accentSoft xl:flex">
                <GitFork className="h-3 w-3 shrink-0" />
                <span className="truncate">{worktreeBranch}</span>
              </span>
              <button
                type="button"
                onClick={onMerge}
                disabled={merging || Boolean(activeTab?.runningId)}
                className="focus-ring flex h-7 items-center gap-1.5 rounded-lg bg-accent px-2.5 text-[12px] font-medium text-white transition hover:bg-accentHover disabled:opacity-40"
                title="Commit this worktree and merge it into the main branch"
              >
                {merging ? (
                  <Loader2 className="h-3 w-3 animate-spin" />
                ) : (
                  <GitMerge className="h-3 w-3" />
                )}
                {merging ? "Merging" : "Merge"}
              </button>
              <button
                type="button"
                onClick={onRemoveWorktree}
                disabled={Boolean(activeTab?.runningId)}
                className="focus-ring grid h-7 w-7 place-items-center rounded-lg text-faint transition hover:bg-raised hover:text-danger disabled:opacity-40"
                title="Discard this worktree"
              >
                <X className="h-3.5 w-3.5" />
              </button>
            </>
          ) : canIsolate ? (
            <button
              type="button"
              onClick={onCreateWorktree}
              disabled={Boolean(activeTab?.runningId)}
              className="focus-ring grid h-8 w-8 place-items-center rounded-lg text-muted transition hover:bg-raised hover:text-ink disabled:opacity-35"
              title="Isolate this chat in its own Git worktree"
            >
              <GitFork className="h-4 w-4" />
            </button>
          ) : null}

          <IconButton
            active={panelOpen}
            label="Toggle overview"
            onClick={() => {
              if (panelOpen) onTogglePanel();
              else onOpenOverview();
            }}
          >
            <AlignLeft className="h-4 w-4" />
          </IconButton>
          <IconButton active={terminalOpen} label="Toggle terminal" onClick={onToggleTerminal}>
            <SquareTerminal className="h-4 w-4" />
          </IconButton>
          <IconButton active={false} label="Toggle files" onClick={onToggleEditor}>
            <FolderOpen className="h-4 w-4" />
          </IconButton>
          <IconButton active={panelOpen} label="Toggle right panel" onClick={onTogglePanel}>
            <PanelRight className="h-4 w-4" />
          </IconButton>
        </div>
      </div>
    </header>
  );
}
