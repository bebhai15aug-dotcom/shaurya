import { useEffect, useMemo, useRef, useState } from "react";
import type { ReactNode } from "react";
import {
  Archive,
  ArchiveRestore,
  Box,
  ChevronDown,
  ChevronRight,
  Cloud,
  Flame,
  FileText,
  FolderPlus,
  Gift,
  Globe,
  Laptop,
  MessageCircle,
  MoreHorizontal,
  Palette,
  Pencil,
  Pin,
  PinOff,
  Puzzle,
  RefreshCw,
  Search,
  Settings,
  Smartphone,
  SquarePen,
  Trash2,
} from "lucide-react";
import type { AgentTab, Project, SessionSummary, TreeNode, WorkspaceInfo } from "../types";
import type { ChatMeta } from "../lib/chatMeta";
import { relativeTime } from "../lib/format";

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
  onOpenSettings: () => void;
  onRefreshSessions: () => void;
  onOpenSession: (id: string) => void;
  onDeleteSession: (id: string) => void;
  onRenameChat: (id: string, title: string) => void;
  onPinChat: (id: string, pinned: boolean) => void;
  onArchiveChat: (id: string, archived: boolean) => void;
  onForkChat: (id: string) => void;
  onOpenSetup: (tab: "skills" | "mcp" | "hooks") => void;
  onOpenBrowser: () => void;
  onOpenArtifact: (path: string) => void;
}

interface ChatRow {
  id: string;
  title: string;
  updatedAt: number;
  turns: number;
  tokens: number;
  draft: boolean;
  pinned: boolean;
  model: string;
}

interface ProjectGroup {
  project: Project;
  threads: ChatRow[];
}

function RailButton({
  active,
  label,
  onClick,
  children,
  badge,
}: {
  active: boolean;
  label: string;
  onClick: () => void;
  children: ReactNode;
  badge?: number;
}) {
  return (
    <button
      type="button"
      onClick={onClick}
      title={label}
      aria-label={label}
      aria-pressed={active}
      className={`focus-ring relative grid h-9 w-9 place-items-center rounded-full transition ${
        active ? "text-accent" : "text-ink/70 hover:bg-black/[0.05] hover:text-ink"
      }`}
    >
      {children}
      {badge ? (
        <span className="pointer-events-none absolute -right-0.5 -top-0.5 grid h-[15px] min-w-[15px] place-items-center rounded-full bg-[#E0453A] px-1 text-[9px] font-bold leading-none text-white ring-2 ring-white">
          {badge}
        </span>
      ) : null}
    </button>
  );
}

/// The little whale that marks a DeepSeek chat, like FreeMilk's row glyph.
function WhaleGlyph() {
  return (
    <svg viewBox="0 0 24 24" className="h-3.5 w-3.5 shrink-0 text-[#8a8f98]" aria-hidden fill="currentColor">
      <path d="M3 13c0-3.6 3.1-6.5 7.2-6.5 3.4 0 5.7 1.7 6.7 4.2 1.4-.2 2.6-1 3.4-2.3.4 2.3-.5 4.3-2.3 5.4-.5 2.4-2.9 4.2-6.2 4.2H6.3C4.4 18 3 16.2 3 13z" />
      <circle cx="8.2" cy="11.6" r="1.1" fill="#fff" />
    </svg>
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
      className={`flex h-8 w-full items-center gap-2 rounded-[8px] px-2 text-left text-[12px] transition hover:bg-surface-2 ${
        danger ? "text-danger" : "text-muted hover:text-ink"
      }`}
    >
      {icon}
      {label}
    </button>
  );
}

/// The glass of orange juice at the top of the sidebar.
function GlassArt() {
  return (
    <svg viewBox="0 0 64 100" className="h-[80px] w-[52px] shrink-0" aria-hidden>
      <path
        d="M12 4 h40 l-5 82 a6 6 0 0 1 -6 6 h-18 a6 6 0 0 1 -6 -6 z"
        fill="#ffffff"
        stroke="#c9c5c1"
        strokeWidth="2.5"
      />
      <path d="M15 30 h34 l-4 56 a4 4 0 0 1 -4 4 h-18 a4 4 0 0 1 -4 -4 z" fill="#e8752d" />
      <path d="M15 30 h34 l-1 12 h-32 z" fill="#f08a45" opacity="0.6" />
      <rect x="21" y="36" width="12" height="12" rx="3" fill="#f8c79f" opacity="0.85" />
      <rect x="34" y="40" width="12" height="12" rx="3" fill="#fad4b3" opacity="0.8" />
      <path
        d="M13 24 q5 -8 11 -2 q5 -7 11 -1 q6 -6 12 2 q1 4 -2 6 h-30 q-3 -1 -2 -5 z"
        fill="#f9e8c8"
      />
    </svg>
  );
}

/// The winter field under the chat: hills, a barn, a tree and the cow.
export function WinterScene() {
  const ornaments = [
    [30, 40, "#f4d06f"],
    [18, 62, "#e05a4f"],
    [44, 66, "#6fb1e0"],
    [28, 84, "#f4d06f"],
    [12, 100, "#e05a4f"],
    [48, 104, "#9ad0a4"],
    [30, 116, "#f4d06f"],
    [8, 126, "#e05a4f"],
    [52, 132, "#6fb1e0"],
  ] as const;
  return (
    <div
      className="pointer-events-none absolute inset-x-0 bottom-0 z-0 h-[400px] overflow-hidden"
      aria-hidden
    >
      <svg viewBox="0 0 1200 400" preserveAspectRatio="xMidYMax slice" className="h-full w-full">
        <path
          d="M0 236 Q150 210 300 230 T600 234 T900 226 T1200 238 V400 H0 Z"
          fill="#dfe3ef"
          opacity="0.9"
        />
        <path d="M0 276 Q200 256 420 280 T800 278 T1200 284 V400 H0 Z" fill="#e9ecf4" />
        <path d="M0 318 Q300 304 600 320 T1200 314 V400 H0 Z" fill="#f5f6fa" />
        {/* barn */}
        <g transform="translate(176 164)" opacity="0.92">
          <rect x="0" y="24" width="44" height="34" fill="#ecd3c4" />
          <path d="M-6 26 L22 0 L50 26 Z" fill="#d99a80" />
          <rect x="17" y="40" width="10" height="18" fill="#c08a72" />
          <rect x="31" y="32" width="8" height="8" fill="#f7ece4" />
        </g>
        {/* tree */}
        <g transform="translate(390 48)">
          <rect x="24" y="150" width="10" height="18" fill="#8b6a52" />
          <polygon points="29,0 10,46 48,46" fill="#7fae8f" />
          <polygon points="29,28 0,92 58,92" fill="#6f9f82" />
          <polygon points="29,58 -12,148 70,148" fill="#5f8f74" />
          {ornaments.map(([x, y, fill], index) => (
            <circle key={index} cx={x + 2} cy={y + 8} r="3.4" fill={fill} />
          ))}
          <polygon points="29,-8 35,2 23,2" fill="#f4d06f" />
        </g>
        {/* cow */}
        <g transform="translate(556 132)">
          <ellipse
            cx="58"
            cy="40"
            rx="52"
            ry="30"
            fill="#f6f7f9"
            stroke="#d7dae1"
            strokeWidth="1.5"
          />
          <ellipse cx="40" cy="30" rx="14" ry="9" fill="#9aa1ab" />
          <ellipse cx="80" cy="50" rx="12" ry="7" fill="#9aa1ab" />
          <rect x="18" y="62" width="10" height="28" rx="4" fill="#eef0f4" stroke="#d7dae1" />
          <rect x="36" y="66" width="10" height="26" rx="4" fill="#9aa1ab" />
          <rect x="70" y="66" width="10" height="26" rx="4" fill="#eef0f4" stroke="#d7dae1" />
          <rect x="88" y="62" width="10" height="28" rx="4" fill="#9aa1ab" />
          <ellipse
            cx="112"
            cy="22"
            rx="20"
            ry="18"
            fill="#f6f7f9"
            stroke="#d7dae1"
            strokeWidth="1.5"
          />
          <ellipse cx="126" cy="30" rx="10" ry="9" fill="#f2c9c1" />
          <circle cx="118" cy="18" r="2.6" fill="#2b2b2e" />
          <path d="M100 10 Q114 -22 132 8 Z" fill="#d9463c" />
          <circle cx="133" cy="7" r="4.5" fill="#ffffff" />
          <path d="M98 36 q14 10 26 0 l2 10 q-15 9 -30 0 z" fill="#d9463c" />
        </g>
        {/* grass */}
        <g stroke="#c9cfd8" strokeWidth="2" fill="none" opacity="0.75">
          <path d="M120 258 l4 -10 M126 258 l0 -12 M132 258 l-4 -10" />
          <path d="M300 292 l4 -10 M306 292 l0 -12 M312 292 l-4 -10" />
          <path d="M770 286 l4 -10 M776 286 l0 -12 M782 286 l-4 -10" />
          <path d="M960 264 l4 -10 M966 264 l0 -12 M972 264 l-4 -10" />
          <path d="M1080 292 l4 -10 M1086 292 l0 -12 M1092 292 l-4 -10" />
        </g>
      </svg>
    </div>
  );
}

export function Sidebar({
  workspace,
  projects,
  sessions,
  openTabs,
  activeId,
  chatMeta,
  clientName,
  onOpenLicense,
  onNewChat,
  onOpenFolder,
  onOpenProject,
  onOpenSettings,
  onRefreshSessions,
  onOpenSession,
  onDeleteSession,
  onRenameChat,
  onPinChat,
  onArchiveChat,
  onForkChat,
  onOpenSetup,
  onOpenBrowser,
  onOpenArtifact,
}: SidebarProps) {
  const [view, setView] = useState<"chats" | "integrations" | "artifacts">("chats");
  const [moreOpen, setMoreOpen] = useState(false);
  const [query, setQuery] = useState("");
  const [searchOpen, setSearchOpen] = useState(false);
  const [menuFor, setMenuFor] = useState<string | null>(null);
  const [renaming, setRenaming] = useState<{ id: string; value: string } | null>(null);
  const [showArchived, setShowArchived] = useState(false);
  const [collapsed, setCollapsed] = useState<Record<string, boolean>>({});
  const searchRef = useRef<HTMLInputElement>(null);

  useEffect(() => {
    const close = () => setMenuFor(null);
    window.addEventListener("shaurya:dismiss-menus", close);
    return () => window.removeEventListener("shaurya:dismiss-menus", close);
  }, []);

  useEffect(() => {
    if (searchOpen) searchRef.current?.focus();
  }, [searchOpen]);

  const groups = useMemo<ProjectGroup[]>(() => {
    const threadsFor = (path: string): ChatRow[] => {
      const map = new Map<string, ChatRow>();
      for (const session of sessions) {
        if (session.runs === 0) continue;
        if (session.main_root !== path && session.root !== path) continue;
        if (chatMeta[session.id]?.archived) continue;
        map.set(session.id, {
          id: session.id,
          title: chatMeta[session.id]?.title ?? session.title,
          updatedAt: session.updated_at,
          turns: session.runs,
          tokens: session.tokens,
          draft: false,
          pinned: Boolean(chatMeta[session.id]?.pinned),
          model: session.model ?? "",
        });
      }
      for (const tab of openTabs) {
        if (tab.mainRoot !== path) continue;
        if (tab.runs.length === 0 && !tab.runningId) continue;
        const existing = map.get(tab.id);
        const title = chatMeta[tab.id]?.title ?? tab.title;
        if (existing) {
          existing.title = title;
          existing.turns = Math.max(existing.turns, tab.runs.length);
          existing.pinned = Boolean(chatMeta[tab.id]?.pinned);
        } else if (!chatMeta[tab.id]?.archived) {
          map.set(tab.id, {
            id: tab.id,
            title,
            updatedAt: tab.createdAt,
            turns: tab.runs.length,
            tokens: 0,
            draft: true,
            pinned: Boolean(chatMeta[tab.id]?.pinned),
            model: "",
          });
        }
      }
      return [...map.values()].sort((left, right) => {
        if (left.pinned !== right.pinned) return left.pinned ? -1 : 1;
        return right.updatedAt - left.updatedAt;
      });
    };

    const list: ProjectGroup[] = [];
    const seen = new Set<string>();
    if (workspace && !projects.some((project) => project.path === workspace.path)) {
      seen.add(workspace.path);
      list.push({
        project: {
          name: workspace.name,
          path: workspace.path,
          added_at: 0,
          opened_at: Date.now(),
          archived: false,
        },
        threads: threadsFor(workspace.path),
      });
    }
    for (const project of projects
      .filter((project) => !project.archived)
      .sort((left, right) => right.opened_at - left.opened_at)) {
      if (seen.has(project.path)) continue;
      seen.add(project.path);
      list.push({ project, threads: threadsFor(project.path) });
    }
    return list;
  }, [projects, workspace, sessions, openTabs, chatMeta]);

  const needle = query.trim().toLowerCase();
  const visibleGroups = groups
    .map((group) => ({
      ...group,
      threads: needle
        ? group.threads.filter((row) => row.title.toLowerCase().includes(needle))
        : group.threads,
    }))
    .filter(
      (group) =>
        !needle ||
        group.threads.length > 0 ||
        group.project.name.toLowerCase().includes(needle),
    );

  const archivedRows = useMemo(() => {
    const rows: ChatRow[] = [];
    for (const group of groups) {
      for (const row of group.threads) {
        if (chatMeta[row.id]?.archived) rows.push(row);
      }
    }
    return rows;
  }, [groups, chatMeta]);

  const artifacts = useMemo(() => {
    const out: { name: string; path: string }[] = [];
    const walk = (nodes: TreeNode[]) => {
      for (const node of nodes) {
        if (node.is_dir && node.name === "shaurya-artifacts") {
          for (const child of node.children ?? []) {
            if (!child.is_dir) out.push({ name: child.name, path: child.path });
          }
        } else if (node.is_dir && node.children) {
          walk(node.children);
        }
      }
    };
    walk(workspace?.tree ?? []);
    return out;
  }, [workspace]);

  const allThreads = groups.reduce((sum, group) => sum + group.threads.length, 0);
  const workingCount = openTabs.filter((tab) => tab.runningId).length;
  const greeting = (clientName.trim() || "there").split(" ")[0];

  const commitRename = () => {
    if (!renaming) return;
    onRenameChat(renaming.id, renaming.value);
    setRenaming(null);
  };

  const threadRow = (row: ChatRow) => {
    const active = row.id === activeId;
    const isRenaming = renaming?.id === row.id;
    return (
      <div key={row.id} className="group relative">
        {isRenaming ? (
          <input
            autoFocus
            value={renaming.value}
            onChange={(event) => setRenaming({ id: row.id, value: event.target.value })}
            onBlur={commitRename}
            onKeyDown={(event) => {
              if (event.key === "Enter") commitRename();
              if (event.key === "Escape") setRenaming(null);
            }}
            className="h-9 w-full rounded-full border border-accent/60 bg-white px-4 text-[14px] text-ink outline-none"
          />
        ) : (
          <button
            type="button"
            onClick={() => onOpenSession(row.id)}
            title={row.title}
            style={
              active
                ? {
                    backgroundImage:
                      "radial-gradient(120% 140% at 50% 0%, rgba(232,117,45,0.22) 0%, rgba(255,255,255,0) 62%)",
                  }
                : undefined
            }
            className={`flex h-9 w-full items-center gap-1.5 px-4 text-left text-[14px] transition ${
              active
                ? "rounded-full bg-white font-medium text-ink shadow-[0_2px_14px_rgba(221,110,40,0.25)] ring-[1.5px] ring-accent"
                : "rounded-full text-ink hover:bg-white/70"
            }`}
          >
            {row.pinned && <Pin className="h-3 w-3 shrink-0 text-faint" />}
            <span className="min-w-0 flex-1 truncate">{row.title}</span>
            {row.model.toLowerCase().includes("deepseek") ? (
              <WhaleGlyph />
            ) : (
              <span className="shrink-0 text-[11px] text-faint">
                {relativeTime(row.updatedAt)}
              </span>
            )}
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
            className="absolute right-1 top-1/2 hidden h-6 w-6 -translate-y-1/2 place-items-center rounded-full text-faint transition hover:bg-black/[0.06] hover:text-ink group-hover:grid"
          >
            <MoreHorizontal className="h-3.5 w-3.5" />
          </button>
        )}
        {menuFor === row.id && (
          <>
            <div className="fixed inset-0 z-30" onClick={() => setMenuFor(null)} />
            <div className="slide-up absolute right-1 top-[calc(100%+2px)] z-40 w-[188px] rounded-[12px] border border-line bg-panel p-1 shadow-pop">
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
                icon={<MessageCircle className="h-3 w-3" />}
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
  };

  return (
    <aside className="flex min-h-0 shrink-0 gap-1.5 pb-2 pl-1.5">
      <nav className="flex w-[52px] shrink-0 flex-col items-center gap-2 bg-transparent py-1">
        <button
          type="button"
          onClick={onNewChat}
          title="New chat"
          aria-label="New chat"
          className="focus-ring grid h-9 w-9 place-items-center rounded-full bg-accent text-white shadow-glow transition hover:bg-accentHover"
        >
          <SquarePen className="h-4 w-4" />
        </button>
        <div className="flex flex-col items-center gap-1 rounded-full bg-white px-1 py-2 shadow-float ring-1 ring-black/[0.04]">
          <RailButton
            active={view === "chats"}
            label="Chats"
            onClick={() => setView("chats")}
            badge={workingCount > 0 ? workingCount : undefined}
          >
            <MessageCircle className="h-[19px] w-[19px]" />
          </RailButton>
          <RailButton
            active={view === "integrations"}
            label="Integrations"
            onClick={() => setView("integrations")}
          >
            <Puzzle className="h-[19px] w-[19px]" />
          </RailButton>
          <RailButton
            active={view === "artifacts"}
            label="Artifacts"
            onClick={() => setView("artifacts")}
          >
            <Box className="h-[19px] w-[19px]" />
          </RailButton>
          <RailButton active={false} label="Browser" onClick={onOpenBrowser}>
            <Globe className="h-[19px] w-[19px]" />
          </RailButton>
          <RailButton active={false} label="License" onClick={onOpenLicense}>
            <Cloud className="h-[19px] w-[19px]" />
          </RailButton>
        </div>
        <div className="mt-auto flex flex-col items-center gap-1 rounded-full bg-white px-1 py-2 shadow-float ring-1 ring-black/[0.04]">
          <RailButton
            active={false}
            label="Working turns"
            onClick={() => setView("chats")}
            badge={workingCount > 0 ? workingCount : undefined}
          >
            <Flame className="h-[18px] w-[18px]" />
          </RailButton>
          <RailButton active={false} label="License details" onClick={onOpenLicense}>
            <Gift className="h-[18px] w-[18px]" />
          </RailButton>
          <RailButton active={false} label="Settings" onClick={onOpenSettings}>
            <Smartphone className="h-[18px] w-[18px]" />
          </RailButton>
          <RailButton active={false} label="Providers and look" onClick={onOpenSettings}>
            <Palette className="h-[18px] w-[18px]" />
          </RailButton>
        </div>
        <div className="relative">
          <button
            type="button"
            onClick={() => setMoreOpen((value) => !value)}
            title="More"
            aria-label="More"
            className="focus-ring grid h-8 w-8 place-items-center rounded-full text-ink/60 transition hover:bg-white/70 hover:text-ink"
          >
            <MoreHorizontal className="h-4 w-4" />
          </button>
          {moreOpen && (
            <>
              <div className="fixed inset-0 z-30" onClick={() => setMoreOpen(false)} />
              <div className="slide-up absolute bottom-0 left-[calc(100%+10px)] z-40 w-[196px] rounded-[14px] border border-line bg-panel p-1 shadow-pop">
                <MenuItem
                  icon={<Settings className="h-3 w-3" />}
                  label="Settings"
                  onClick={() => {
                    setMoreOpen(false);
                    onOpenSettings();
                  }}
                />
                <MenuItem
                  icon={<Gift className="h-3 w-3" />}
                  label="License"
                  onClick={() => {
                    setMoreOpen(false);
                    onOpenLicense();
                  }}
                />
                <MenuItem
                  icon={<FolderPlus className="h-3 w-3" />}
                  label="Open project"
                  onClick={() => {
                    setMoreOpen(false);
                    onOpenFolder();
                  }}
                />
                <MenuItem
                  icon={<RefreshCw className="h-3 w-3" />}
                  label="Refresh chats"
                  onClick={() => {
                    setMoreOpen(false);
                    onRefreshSessions();
                  }}
                />
              </div>
            </>
          )}
        </div>
      </nav>

      <div className="flex w-[300px] shrink-0 flex-col rounded-[20px] bg-[#F1F0EF] shadow-[0_1px_3px_rgba(30,30,40,0.08)]">
        <div className="flex shrink-0 items-center gap-1 px-4 pb-2 pt-4">
          <GlassArt />
          <h1 className="min-w-0 truncate text-[30px] font-bold leading-none tracking-[-0.02em] text-ink">
            Hello, {greeting}
          </h1>
        </div>

        <div className="shrink-0 px-3 pb-1">
          {searchOpen && view === "chats" && (
            <div className="relative mb-1.5">
              <Search className="pointer-events-none absolute left-3 top-1/2 h-3.5 w-3.5 -translate-y-1/2 text-faint" />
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
                className="focus-ring h-8 w-full rounded-full border border-line bg-white/80 pl-8 pr-3 text-[12px] text-ink outline-none placeholder:text-placeholder focus:border-accent/50"
              />
            </div>
          )}
        </div>

        <div className="thin-scroll min-h-0 flex-1 overflow-y-auto px-3 pb-2">
          {view === "integrations" && (
            <div className="space-y-2 pt-1">
              <h2 className="px-2 pb-0.5 text-[13px] font-semibold text-ink">Integrations</h2>
              {[
                {
                  title: "Providers",
                  body: "Models and API keys for this Mac.",
                  action: "Open settings",
                  run: onOpenSettings,
                },
                {
                  title: "Skills",
                  body: "SKILL.md folders added to this chat.",
                  action: "Open skills",
                  run: () => onOpenSetup("skills"),
                },
                {
                  title: "MCP servers",
                  body: "Tools from the mcp.json files.",
                  action: "Open MCP",
                  run: () => onOpenSetup("mcp"),
                },
                {
                  title: "Hooks",
                  body: "Scripts that run around tools and at turn end.",
                  action: "Open hooks",
                  run: () => onOpenSetup("hooks"),
                },
              ].map((row) => (
                <div key={row.title} className="rounded-[16px] bg-white/75 p-3 shadow-float">
                  <div className="text-[13px] font-semibold text-ink">{row.title}</div>
                  <p className="mt-0.5 text-[12px] leading-relaxed text-muted">{row.body}</p>
                  <button
                    type="button"
                    onClick={row.run}
                    className="mt-2 h-7 rounded-full bg-accent px-3 text-[12px] font-medium text-white transition hover:bg-accentHover"
                  >
                    {row.action}
                  </button>
                </div>
              ))}
            </div>
          )}
          {view === "artifacts" && (
            <div className="pt-1">
              <h2 className="px-2 pb-1 text-[13px] font-semibold text-ink">Artifacts</h2>
              {artifacts.length === 0 ? (
                <p className="px-2 py-3 text-[12px] leading-relaxed text-faint">
                  No artifacts yet. Ask for a report or a page and it shows up here.
                </p>
              ) : (
                artifacts.map((file) => (
                  <button
                    key={file.path}
                    type="button"
                    onClick={() => onOpenArtifact(file.path)}
                    title={file.path}
                    className="flex h-9 w-full items-center gap-2 rounded-full px-3 text-left text-[13px] text-ink transition hover:bg-white/70"
                  >
                    <FileText className="h-3.5 w-3.5 shrink-0 text-muted" />
                    <span className="min-w-0 flex-1 truncate">{file.name}</span>
                  </button>
                ))
              )}
            </div>
          )}
          {view === "chats" && (
            <>
          {visibleGroups.length === 0 && (
            <p className="px-2 py-3 text-[12px] leading-relaxed text-faint">
              {needle ? "No chats match." : "No projects yet. Add a folder to start."}
            </p>
          )}
          {visibleGroups.map((group) => {
            const isCollapsed = !needle && collapsed[group.project.path];
            const isCurrent = workspace?.path === group.project.path;
            return (
              <div key={group.project.path} className="pb-1.5">
                <button
                  type="button"
                  onClick={() => {
                    if (needle) return;
                    setCollapsed((previous) => ({
                      ...previous,
                      [group.project.path]: !previous[group.project.path],
                    }));
                    if (!isCurrent) onOpenProject(group.project.path);
                  }}
                  title={group.project.path}
                  className="group flex h-11 w-full items-center gap-2.5 rounded-[12px] px-2 text-left transition hover:bg-black/[0.035]"
                >
                  <span className="grid h-8 w-8 shrink-0 place-items-center rounded-[10px] bg-[#E5E3E1] text-[#6E6E73]">
                    <Laptop className="h-4 w-4" />
                  </span>
                  <span className="min-w-0 flex-1 truncate text-[15px] font-semibold text-ink">
                    {group.project.name}
                  </span>
                  {isCollapsed ? (
                    <ChevronRight className="h-3.5 w-3.5 shrink-0 text-faint" />
                  ) : (
                    <ChevronDown className="h-3.5 w-3.5 shrink-0 text-faint" />
                  )}
                </button>
                {!isCollapsed && (
                  <div className="mt-0.5 space-y-1 pl-1">
                    {group.threads.length === 0 ? (
                      <p className="px-4 py-1.5 text-[12px] text-faint">No chats yet.</p>
                    ) : (
                      group.threads.map(threadRow)
                    )}
                  </div>
                )}
              </div>
            );
          })}

          {archivedRows.length > 0 && (
            <div className="mt-1">
              <button
                type="button"
                onClick={() => setShowArchived((value) => !value)}
                className="flex h-8 w-full items-center gap-2 rounded-full px-3 text-left text-[12px] text-muted transition hover:bg-black/[0.04] hover:text-ink"
              >
                <Archive className="h-3 w-3" />
                Archived ({archivedRows.length})
              </button>
              {showArchived &&
                archivedRows.map((row) => (
                  <div
                    key={row.id}
                    className="flex h-8 items-center gap-1 px-3 hover:bg-black/[0.04]"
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
                      className="grid h-5 w-5 shrink-0 place-items-center rounded-md text-faint hover:bg-black/[0.06] hover:text-ink"
                      title="Restore chat"
                    >
                      <ArchiveRestore className="h-3 w-3" />
                    </button>
                  </div>
                ))}
            </div>
          )}
            </>
          )}
        </div>

        <div className="shrink-0 px-3 pb-3 pt-1">
          <div className="flex items-center gap-3 px-2 pb-2 text-[12px] text-muted">
            <span className="flex items-center gap-1.5">
              Working
              <span className="grid h-[18px] min-w-[18px] place-items-center rounded-full bg-accent px-1 text-[10px] font-semibold leading-none text-white">
                {workingCount}
              </span>
            </span>
            <span className="flex items-center gap-1.5">
              Settled
              <span className="grid h-[18px] min-w-[18px] place-items-center rounded-full bg-accent px-1 text-[10px] font-semibold leading-none text-white">
                {allThreads}
              </span>
            </span>
            <button
              type="button"
              onClick={onRefreshSessions}
              title="Refresh chats"
              aria-label="Refresh chats"
              className="ml-auto grid h-6 w-6 place-items-center rounded-full text-faint transition hover:bg-black/[0.06] hover:text-ink"
            >
              <RefreshCw className="h-3 w-3" />
            </button>
          </div>
          <button
            type="button"
            onClick={onOpenFolder}
            className="focus-ring flex h-10 w-full items-center justify-center gap-2 rounded-[14px] bg-accent px-3 text-[13px] font-semibold text-white shadow-glow transition hover:bg-accentHover"
          >
            <FolderPlus className="h-4 w-4" />
            Open project
          </button>
        </div>
      </div>
    </aside>
  );
}
