import { useEffect, useMemo, useRef, useState } from "react";
import type { ReactNode } from "react";
import {
  Archive,
  ArchiveRestore,
  ChevronDown,
  FolderOpen,
  FolderPlus,
  MessageSquare,
  MoreHorizontal,
  Pencil,
  Pin,
  PinOff,
  RefreshCw,
  Search,
  Settings,
  SquarePen,
  Trash2,
} from "lucide-react";
import type { AgentTab, Project, SessionSummary, WorkspaceInfo } from "../types";
import type { ChatMeta } from "../lib/chatMeta";
import { relativeTime } from "../lib/format";
import { Logo } from "./Brand";

interface SidebarProps {
  workspace: WorkspaceInfo | null;
  projects: Project[];
  sessions: SessionSummary[];
  openTabs: AgentTab[];
  activeSessionIds: string[];
  activeId: string;
  chatMeta: Record<string, ChatMeta>;
  clientName: string;
  onOpenLicense: () => void;
  onNewChat: () => void;
  onOpenFolder: () => void;
  onOpenProject: (path: string) => void;
  onOpenFiles: () => void;
  onOpenSettings: () => void;
  onRefreshSessions: () => void;
  onOpenSession: (id: string) => void;
  onDeleteSession: (id: string) => void;
  onRenameChat: (id: string, title: string) => void;
  onPinChat: (id: string, pinned: boolean) => void;
  onArchiveChat: (id: string, archived: boolean) => void;
  onForkChat: (id: string) => void;
}

interface ChatRow {
  id: string;
  title: string;
  updatedAt: number;
  turns: number;
  tokens: number;
  draft: boolean;
  pinned: boolean;
}

function RailButton({
  active,
  label,
  onClick,
  children,
}: {
  active: boolean;
  label: string;
  onClick: () => void;
  children: ReactNode;
}) {
  return (
    <button
      type="button"
      onClick={onClick}
      title={label}
      aria-label={label}
      aria-pressed={active}
      className={`focus-ring grid h-10 w-10 place-items-center rounded-full transition ${
        active ? "bg-accent/10 text-accent" : "text-muted hover:bg-surface-2 hover:text-ink"
      }`}
    >
      {children}
    </button>
  );
}

function ActionRow({
  icon,
  label,
  onClick,
  right,
}: {
  icon: ReactNode;
  label: string;
  onClick?: () => void;
  right?: ReactNode;
}) {
  return (
    <button
      type="button"
      onClick={onClick}
      className="flex h-8 w-full items-center gap-2.5 rounded-[7px] px-2 text-left text-[13px] text-ink transition hover:bg-raised"
    >
      <span className="grid h-4 w-4 shrink-0 place-items-center text-muted">{icon}</span>
      <span className="min-w-0 flex-1 truncate">{label}</span>
      {right}
    </button>
  );
}

function MenuItem({
  icon,
  label,
  onClick,
  danger = false,
}: {
  icon: ReactNode;
  label: string;
  onClick: () => void;
  danger?: boolean;
}) {
  return (
    <button
      type="button"
      onClick={onClick}
      className={`flex h-7 w-full items-center gap-2 rounded-[6px] px-2 text-left text-[12px] transition hover:bg-raised ${
        danger ? "text-danger" : "text-muted hover:text-ink"
      }`}
    >
      {icon}
      {label}
    </button>
  );
}

export function Sidebar({
  workspace,
  projects,
  sessions,
  openTabs,
  activeSessionIds,
  activeId,
  chatMeta,
  clientName,
  onOpenLicense,
  onNewChat,
  onOpenFolder,
  onOpenProject,
  onOpenFiles,
  onOpenSettings,
  onRefreshSessions,
  onOpenSession,
  onDeleteSession,
  onRenameChat,
  onPinChat,
  onArchiveChat,
  onForkChat,
}: SidebarProps) {
  const [query, setQuery] = useState("");
  const [searchOpen, setSearchOpen] = useState(false);
  const [menuFor, setMenuFor] = useState<string | null>(null);
  const [renaming, setRenaming] = useState<{ id: string; value: string } | null>(null);
  const [showArchived, setShowArchived] = useState(false);
  const searchRef = useRef<HTMLInputElement>(null);

  useEffect(() => {
    const close = () => setMenuFor(null);
    window.addEventListener("shaurya:dismiss-menus", close);
    return () => window.removeEventListener("shaurya:dismiss-menus", close);
  }, []);

  useEffect(() => {
    if (searchOpen) searchRef.current?.focus();
  }, [searchOpen]);

  const rows = useMemo(() => {
    if (!workspace) return [] as ChatRow[];
    const map = new Map<string, ChatRow>();
    for (const session of sessions) {
      if (session.runs === 0) continue;
      if (session.main_root !== workspace.path && session.root !== workspace.path) continue;
      map.set(session.id, {
        id: session.id,
        title: chatMeta[session.id]?.title ?? session.title,
        updatedAt: session.updated_at,
        turns: session.runs,
        tokens: session.tokens,
        draft: false,
        pinned: Boolean(chatMeta[session.id]?.pinned),
      });
    }
    for (const tab of openTabs) {
      if (tab.mainRoot !== workspace.path) continue;
      if (tab.runs.length === 0 && !tab.runningId) continue;
      const existing = map.get(tab.id);
      const title = chatMeta[tab.id]?.title ?? tab.title;
      if (existing) {
        existing.title = title;
        existing.turns = Math.max(existing.turns, tab.runs.length);
        existing.pinned = Boolean(chatMeta[tab.id]?.pinned);
      } else {
        map.set(tab.id, {
          id: tab.id,
          title,
          updatedAt: tab.createdAt,
          turns: tab.runs.length,
          tokens: 0,
          draft: true,
          pinned: Boolean(chatMeta[tab.id]?.pinned),
        });
      }
    }
    return [...map.values()].sort((left, right) => {
      if (left.pinned !== right.pinned) return left.pinned ? -1 : 1;
      return right.updatedAt - left.updatedAt;
    });
  }, [sessions, openTabs, workspace, chatMeta]);

  const needle = query.trim().toLowerCase();
  const activeRows = rows.filter(
    (row) =>
      !chatMeta[row.id]?.archived &&
      (!needle || row.title.toLowerCase().includes(needle)),
  );
  const archivedRows = rows.filter((row) => chatMeta[row.id]?.archived);

  const otherProjects = useMemo(
    () =>
      projects
        .filter((project) => !project.archived && project.path !== workspace?.path)
        .sort((left, right) => right.opened_at - left.opened_at),
    [projects, workspace],
  );

  const archivedProjects = projects.filter((project) => project.archived);
  const workingCount = openTabs.filter((tab) => tab.runningId).length;
  const settledCount = rows.length;

  const commitRename = () => {
    if (!renaming) return;
    onRenameChat(renaming.id, renaming.value);
    setRenaming(null);
  };

  return (
    <aside className="flex min-h-0 shrink-0">
      <nav className="flex w-[60px] shrink-0 flex-col items-center gap-1.5 bg-shell px-2 py-2">
        <div className="flex flex-col items-center gap-1 rounded-full bg-white px-1.5 py-2 shadow-float ring-1 ring-black/[0.04]">
          <RailButton active label="Chats" onClick={() => undefined}>
            <Logo className="h-[18px] w-[18px] text-accent" />
          </RailButton>
          <RailButton active={false} label="Files panel" onClick={onOpenFiles}>
            <FolderOpen className="h-[18px] w-[18px]" />
          </RailButton>
          <RailButton active={false} label="New project" onClick={onOpenFolder}>
            <FolderPlus className="h-[18px] w-[18px]" />
          </RailButton>
          <RailButton active={false} label="Search" onClick={() => setSearchOpen(true)}>
            <MessageSquare className="h-[18px] w-[18px]" />
          </RailButton>
        </div>
        <div className="mt-auto flex flex-col items-center gap-1 rounded-full bg-white px-1.5 py-2 shadow-float ring-1 ring-black/[0.04]">
          <RailButton active={false} label="Settings" onClick={onOpenSettings}>
            <Settings className="h-[18px] w-[18px]" />
          </RailButton>
          <button
            type="button"
            onClick={onOpenLicense}
            title="License details"
            aria-label="License details"
            className="focus-ring grid h-9 w-9 place-items-center rounded-full bg-accent text-[12px] font-semibold text-white shadow-glow transition hover:bg-accentHover"
          >
            {(clientName.trim() || "S").slice(0, 1).toUpperCase()}
          </button>
        </div>
      </nav>

      <div className="flex w-[262px] shrink-0 flex-col bg-shell">
        <div className="shrink-0 px-2 pb-1 pt-2">
          <ActionRow icon={<SquarePen className="h-[15px] w-[15px]" />} label="New chat" onClick={onNewChat} />
          <ActionRow icon={<FolderPlus className="h-[15px] w-[15px]" />} label="New project" onClick={onOpenFolder} />
          <ActionRow
            icon={<Search className="h-[15px] w-[15px]" />}
            label="Search"
            onClick={() => setSearchOpen((value) => !value)}
          />

          {searchOpen && (
            <div className="relative mt-1 px-0.5 pb-1">
              <Search className="pointer-events-none absolute left-2.5 top-1/2 h-3.5 w-3.5 -translate-y-1/2 text-faint" />
              <input
                ref={searchRef}
                value={query}
                onChange={(event) => setQuery(event.target.value)}
                onKeyDown={(event) => {
                  if (event.key === "Escape") {
                    setQuery("");
                    setSearchOpen(false);
                  }
                }}
                placeholder="Search chats"
                spellCheck={false}
                className="focus-ring h-8 w-full rounded-lg border border-line bg-panel pl-8 pr-2 text-[12px] text-ink outline-none placeholder:text-placeholder focus:border-lineStrong"
              />
            </div>
          )}
        </div>

        <div className="thin-scroll min-h-0 flex-1 overflow-y-auto px-2 pb-2">
          {!workspace ? (
            <div className="px-2 pt-2">
              <div className="pb-1 text-[11px] font-medium text-faint">Projects</div>
              {projects.filter((project) => !project.archived).length === 0 && (
                <p className="px-1.5 py-2 text-[12px] leading-relaxed text-faint">
                  No projects yet. Add a folder to start.
                </p>
              )}
              {projects
                .filter((project) => !project.archived)
                .sort((left, right) => right.opened_at - left.opened_at)
                .map((project) => (
                  <button
                    key={project.path}
                    type="button"
                    onClick={() => onOpenProject(project.path)}
                    title={project.path}
                    className="flex h-11 w-full items-center gap-2.5 rounded-[12px] px-2 text-left text-[13px] font-semibold text-ink transition hover:bg-raised"
                  >
                    <span className="grid h-8 w-8 shrink-0 place-items-center rounded-[10px] bg-raised text-muted">
                      <FolderOpen className="h-4 w-4" />
                    </span>
                    <span className="truncate">{project.name}</span>
                    <span className="ml-auto shrink-0 text-[11px] text-faint">
                      {relativeTime(project.opened_at)}
                    </span>
                  </button>
                ))}
            </div>
          ) : (
            <>
              <div className="group flex items-center gap-2 px-2 pb-2 pt-2">
                <span className="grid h-8 w-8 shrink-0 place-items-center rounded-[10px] bg-raised text-muted">
                  <FolderOpen className="h-4 w-4" />
                </span>
                <span className="min-w-0 flex-1 truncate text-[14px] font-semibold text-ink">
                  {workspace.name}
                </span>
                {needle && (
                  <span className="text-[11px] text-faint">{activeRows.length}</span>
                )}
                <button
                  type="button"
                  onClick={onRefreshSessions}
                  title="Refresh chats"
                  aria-label="Refresh chats"
                  className="grid h-5 w-5 place-items-center rounded-md text-faint opacity-0 transition hover:bg-raised hover:text-ink group-hover:opacity-100"
                >
                  <RefreshCw className="h-3 w-3" />
                </button>
              </div>

              {activeRows.length === 0 && (
                <p className="px-2 py-2 text-[12px] leading-relaxed text-faint">
                  {needle ? "No chats match." : "No chats yet. Start a new chat."}
                </p>
              )}

              {activeRows.map((row) => {
                const active = row.id === activeId;
                const isRenaming = renaming?.id === row.id;
                const open = activeSessionIds.includes(row.id);
                return (
                  <div
                    key={row.id}
                    className={`group relative flex h-9 items-center rounded-full pr-2 transition ${
                      active
                        ? "bg-white shadow-glow ring-1 ring-accent/70"
                        : "hover:bg-raised"
                    }`}
                  >
                    {isRenaming ? (
                      <input
                        autoFocus
                        value={renaming.value}
                        onChange={(event) =>
                          setRenaming({ id: row.id, value: event.target.value })
                        }
                        onBlur={commitRename}
                        onKeyDown={(event) => {
                          if (event.key === "Enter") commitRename();
                          if (event.key === "Escape") setRenaming(null);
                        }}
                        className="mx-1 h-6 min-w-0 flex-1 rounded-md border border-lineStrong bg-panel px-1.5 text-[12px] text-ink outline-none"
                      />
                    ) : (
                      <button
                        type="button"
                        onClick={() => onOpenSession(row.id)}
                        className="flex min-w-0 flex-1 items-center gap-1.5 px-3.5 text-left text-[13px] text-ink"
                        title={row.title}
                      >
                        {row.pinned && <Pin className="h-3 w-3 shrink-0 text-faint" />}
                        {open && (
                          <span className="h-1.5 w-1.5 shrink-0 rounded-full bg-accent" />
                        )}
                        <span className="min-w-0 flex-1 truncate">{row.title}</span>
                        <span className="shrink-0 text-[11px] text-faint">
                          {relativeTime(row.updatedAt)}
                        </span>
                      </button>
                    )}

                    {!isRenaming && (
                      <button
                        type="button"
                        onClick={(event) => {
                          event.stopPropagation();
                          window.dispatchEvent(new CustomEvent("shaurya:dismiss-menus"));
                          setMenuFor((value) => (value === row.id ? null : row.id));
                        }}
                        title="Chat actions"
                        aria-label="Chat actions"
                        className="grid h-5 w-5 shrink-0 place-items-center rounded-md text-faint opacity-0 transition hover:bg-hover hover:text-ink group-hover:opacity-100"
                      >
                        <MoreHorizontal className="h-3.5 w-3.5" />
                      </button>
                    )}

                    {menuFor === row.id && (
                      <>
                        <div
                          className="fixed inset-0 z-30"
                          onClick={() => setMenuFor(null)}
                        />
                        <div className="slide-up absolute right-1 top-[calc(100%+2px)] z-40 w-[188px] rounded-[10px] border border-line bg-panel p-1 shadow-pop">
                          <MenuItem
                            icon={<Pencil className="h-3 w-3" />}
                            label="Rename"
                            onClick={() => {
                              setMenuFor(null);
                              setRenaming({ id: row.id, value: row.title });
                            }}
                          />
                          <MenuItem
                            icon={
                              chatMeta[row.id]?.pinned ? (
                                <PinOff className="h-3 w-3" />
                              ) : (
                                <Pin className="h-3 w-3" />
                              )
                            }
                            label={chatMeta[row.id]?.pinned ? "Unpin" : "Pin"}
                            onClick={() => {
                              setMenuFor(null);
                              onPinChat(row.id, !chatMeta[row.id]?.pinned);
                            }}
                          />
                          <MenuItem
                            icon={<MessageSquare className="h-3 w-3" />}
                            label="Fork chat"
                            onClick={() => {
                              setMenuFor(null);
                              onForkChat(row.id);
                            }}
                          />
                          <MenuItem
                            icon={<Archive className="h-3 w-3" />}
                            label="Archive"
                            onClick={() => {
                              setMenuFor(null);
                              onArchiveChat(row.id, true);
                            }}
                          />
                          <MenuItem
                            icon={<Trash2 className="h-3 w-3" />}
                            label="Delete"
                            danger
                            onClick={() => {
                              setMenuFor(null);
                              onDeleteSession(row.id);
                            }}
                          />
                        </div>
                      </>
                    )}
                  </div>
                );
              })}

              {otherProjects.length > 0 && (
                <>
                  <div className="px-2 pb-1 pt-4 text-[11px] font-medium text-faint">
                    Projects
                  </div>
                  {otherProjects.map((project) => (
                    <button
                      key={project.path}
                      type="button"
                      onClick={() => onOpenProject(project.path)}
                      className="flex h-8 w-full items-center gap-2 rounded-[7px] px-2 text-left text-[13px] text-muted transition hover:bg-raised hover:text-ink"
                      title={project.path}
                    >
                      <FolderOpen className="h-3.5 w-3.5 shrink-0 text-faint" />
                      <span className="truncate">{project.name}</span>
                      <span className="ml-auto shrink-0 text-[11px] text-faint">
                        {relativeTime(project.opened_at)}
                      </span>
                    </button>
                  ))}
                </>
              )}

              {archivedRows.length > 0 && (
                <div className="mt-2">
                  <button
                    type="button"
                    onClick={() => setShowArchived((value) => !value)}
                    className="flex h-7 w-full items-center gap-1.5 rounded-[7px] px-2 text-left text-[12px] text-muted transition hover:bg-raised hover:text-ink"
                  >
                    <Archive className="h-3 w-3" />
                    Archived ({archivedRows.length})
                  </button>
                  {showArchived &&
                    archivedRows.map((row) => (
                      <div
                        key={row.id}
                        className="group flex h-8 items-center gap-1 rounded-[7px] px-2 hover:bg-raised"
                      >
                        <button
                          type="button"
                          onClick={() => onOpenSession(row.id)}
                          className="min-w-0 flex-1 truncate text-left text-[13px] text-muted hover:text-ink"
                          title={row.title}
                        >
                          {row.title}
                        </button>
                        <button
                          type="button"
                          onClick={() => onArchiveChat(row.id, false)}
                          className="grid h-5 w-5 shrink-0 place-items-center rounded-md text-faint hover:bg-hover hover:text-ink"
                          title="Restore chat"
                        >
                          <ArchiveRestore className="h-3 w-3" />
                        </button>
                      </div>
                    ))}
                </div>
              )}

              {archivedProjects.length > 0 && (
                <div className="px-2 pt-3 text-[11px] leading-relaxed text-faint">
                  {archivedProjects.length} archived project
                  {archivedProjects.length === 1 ? "" : "s"}. Open Projects in the top bar to
                  restore.
                </div>
              )}
            </>
          )}
        </div>

        <div className="shrink-0 px-2 pb-2 pt-2">
          <div className="mb-2 space-y-1">
            <div className="flex h-8 items-center gap-2 px-2 text-[13px] font-medium text-ink">
              <span>Working</span>
              <ChevronDown className="h-3 w-3 text-faint" />
              <span className="grid h-[18px] min-w-[18px] place-items-center rounded-full bg-accent px-1 text-[10px] font-semibold leading-none text-white">
                {workingCount}
              </span>
            </div>
            <div className="flex h-8 items-center gap-2 px-2 text-[13px] font-medium text-ink">
              <span>Settled</span>
              <ChevronDown className="h-3 w-3 text-faint" />
              <span className="grid h-[18px] min-w-[18px] place-items-center rounded-full bg-accent px-1 text-[10px] font-semibold leading-none text-white">
                {settledCount}
              </span>
            </div>
          </div>

          <button
            type="button"
            onClick={onOpenFolder}
            className="focus-ring flex h-9 w-full items-center justify-center gap-2 rounded-lg bg-accent px-3 text-[13px] font-medium text-white shadow-card transition hover:bg-accentHover"
          >
            <FolderPlus className="h-4 w-4" />
            Open project
          </button>
        </div>
      </div>
    </aside>
  );
}
