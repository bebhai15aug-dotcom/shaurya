import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { Download, PanelRight, TriangleAlert, X } from "lucide-react";
import { invoke } from "@tauri-apps/api/core";
import { listen } from "@tauri-apps/api/event";
import { confirm as confirmDialog, open } from "@tauri-apps/plugin-dialog";

import { ActivationScreen } from "./components/ActivationScreen";
import { AgentSetupModal } from "./components/AgentSetupModal";
import type { SetupTab } from "./components/AgentSetupModal";
import { ChatPane } from "./components/ChatPane";
import { CommandPalette } from "./components/CommandPalette";
import { Header } from "./components/Header";
import { LicenseModal } from "./components/LicenseModal";
import { ProjectHome } from "./components/ProjectHome";
import { SettingsModal } from "./components/SettingsModal";
import { Sidebar } from "./components/Sidebar";
import { SidePanel } from "./components/SidePanel";
import type { PanelTab } from "./components/SidePanel";
import { appendReasoning, appendText, clearReasoning, clearText, makeId, updateTool } from "./lib/format";
import { compactRuns } from "./lib/compact";
import { buildHistory } from "./lib/history";
import { loadChatMeta, saveChatMeta, type ChatMeta } from "./lib/chatMeta";
import { SHORTCUT_EVENT, loadShortcuts, shortcutMatches } from "./lib/shortcuts";
import { expiryWarning } from "./lib/license";
import { hasReadyProvider } from "./lib/providers";
import { findSlashCommand } from "./lib/slash";
import type {
  AgentEvent,
  AgentTab,
  Attachment,
  ChatItem,
  CloudState,
  ContextPath,
  DiffInfo,
  DiffTab,
  EditorTab,
  FilePreview,
  FileTab,
  GitInfo,
  LicenseState,
  MergeResult,
  Project,
  QueuedMessage,
  Run,
  SessionSummary,
  Settings,
  SettingsView,
  ShellTab,
  UpdateInfo,
  Skill,
  StoredSession,
  TerminalEntry,
  TerminalExit,
  TerminalLine,
  TreeNode,
  UndoResult,
  WorkspaceInfo,
  WorktreeInfo,
} from "./types";

function createTab(mainRoot: string): AgentTab {
  return {
    id: makeId("thread"),
    title: "New chat",
    createdAt: Date.now(),
    root: mainRoot,
    mainRoot,
    worktree: null,
    runs: [],
    runningId: null,
  };
}

function updateRun(
  tabs: AgentTab[],
  threadId: string,
  runId: string,
  prompt: string,
  mode: string,
  update: (run: Run) => Run,
): AgentTab[] {
  return tabs.map((tab) => {
    if (tab.id !== threadId) return tab;
    const exists = tab.runs.some((run) => run.id === runId);
    const runs = exists
      ? tab.runs.map((run) => (run.id === runId ? update(run) : run))
      : [...tab.runs, update({ id: runId, prompt, items: [], running: true, mode })];
    return { ...tab, runs };
  });
}

function firstLineTitle(prompt: string): string {
  const text = prompt.replace(/\s+/g, " ").trim();
  if (!text) return "New chat";
  return text.length > 46 ? `${text.slice(0, 46)}…` : text;
}

function flattenPaths(nodes: TreeNode[], out: ContextPath[]): void {
  for (const node of nodes) {
    if (out.length >= 4000) return;
    if (node.is_dir) {
      out.push({ path: node.path, isDir: true });
      flattenPaths(node.children ?? [], out);
    } else {
      out.push({ path: node.path, isDir: false });
    }
  }
}

export default function App() {
  const [settings, setSettings] = useState<SettingsView | null>(null);
  const [workspace, setWorkspace] = useState<WorkspaceInfo | null>(null);
  const [tree, setTree] = useState<WorkspaceInfo | null>(null);
  const [tabs, setTabs] = useState<AgentTab[]>([]);
  const [activeTabId, setActiveTabId] = useState("");
  const [editorTabs, setEditorTabs] = useState<EditorTab[]>([]);
  const [activeEditorKey, setActiveEditorKey] = useState<string | null>(null);
  const [sidebarOpen, setSidebarOpen] = useState(true);
  const [sessions, setSessions] = useState<SessionSummary[]>([]);
  const [projects, setProjects] = useState<Project[]>([]);
  const [busyProject, setBusyProject] = useState<string | null>(null);
  const [chatMeta, setChatMeta] = useState<Record<string, ChatMeta>>({});
  const [queues, setQueues] = useState<Record<string, QueuedMessage[]>>({});
  const [attachments, setAttachments] = useState<Attachment[]>([]);
  const [queuePaused, setQueuePaused] = useState<Record<string, boolean>>({});
  const [planModes, setPlanModes] = useState<Record<string, boolean>>({});
  const [paletteOpen, setPaletteOpen] = useState(false);
  const [setupTab, setSetupTab] = useState<SetupTab | null>(null);
  const [skills, setSkills] = useState<Skill[]>([]);
  const [gitInfo, setGitInfo] = useState<GitInfo | null>(null);
  const [mainGit, setMainGit] = useState<GitInfo | null>(null);
  const [terminalTabs, setTerminalTabs] = useState<ShellTab[]>([
    { id: "agent", kind: "agent", title: "Agent output", cwd: "" },
  ]);
  const [activeTerminalId, setActiveTerminalId] = useState("agent");
  const [terminalEntries, setTerminalEntries] = useState<TerminalEntry[]>([]);
  const [terminalRunning, setTerminalRunning] = useState(false);
  const [panelOpen, setPanelOpen] = useState(false);
  const [panelTab, setPanelTab] = useState<PanelTab>("overview");
  const [showSettings, setShowSettings] = useState(false);
  const [license, setLicense] = useState<LicenseState | null>(null);
  const [showLicense, setShowLicense] = useState(false);
  const [expiryDismissed, setExpiryDismissed] = useState(false);
  const [updateInfo, setUpdateInfo] = useState<UpdateInfo | null>(null);
  const [updateDismissed, setUpdateDismissed] = useState(false);
  const [updateBusy, setUpdateBusy] = useState(false);
  const [updatePercent, setUpdatePercent] = useState<number | null>(null);
  const [updateError, setUpdateError] = useState<string | null>(null);
  const [toast, setToast] = useState<string | null>(null);
  const [savingKey, setSavingKey] = useState<string | null>(null);
  const [merging, setMerging] = useState(false);

  const tabsRef = useRef<AgentTab[]>([]);
  const activeTabIdRef = useRef("");
  const startingRef = useRef<Set<string>>(new Set());
  const shortcutsRef = useRef(loadShortcuts());

  useEffect(() => {
    tabsRef.current = tabs;
  }, [tabs]);

  useEffect(() => {
    activeTabIdRef.current = activeTabId;
  }, [activeTabId]);

  const activeTab = tabs.find((tab) => tab.id === activeTabId) ?? tabs[0] ?? null;
  const activeRoot = activeTab?.root ?? null;
  const activeEditorTab = editorTabs.find((tab) => tab.key === activeEditorKey) ?? null;

  useEffect(() => {
    if (tabs.length > 0 && !tabs.some((tab) => tab.id === activeTabId)) {
      setActiveTabId(tabs[0].id);
    }
  }, [tabs, activeTabId]);

  useEffect(() => {
    setActiveEditorKey(null);
  }, [activeTabId]);

  useEffect(() => {
    if (activeEditorKey && !editorTabs.some((tab) => tab.key === activeEditorKey)) {
      setActiveEditorKey(null);
    }
  }, [editorTabs, activeEditorKey]);

  useEffect(() => {
    setChatMeta(loadChatMeta());
  }, []);

  // The shortcut editor saves to the browser store and then fires this event.
  useEffect(() => {
    const reload = () => {
      shortcutsRef.current = loadShortcuts();
    };
    window.addEventListener(SHORTCUT_EVENT, reload);
    return () => window.removeEventListener(SHORTCUT_EVENT, reload);
  }, []);

  /// The terminal is a panel tab, so the chat stays visible beside it.
  const toggleTerminal = useCallback(() => {
    if (panelOpen && panelTab === "terminal") {
      setPanelOpen(false);
    } else {
      setPanelTab("terminal");
      setPanelOpen(true);
    }
  }, [panelOpen, panelTab]);

  useEffect(() => {
    const onKey = (event: KeyboardEvent) => {
      const combos = shortcutsRef.current;
      if (shortcutMatches(event, combos.palette)) {
        event.preventDefault();
        window.dispatchEvent(new Event("shaurya:dismiss-menus"));
        setPaletteOpen((value) => !value);
        return;
      }
      if (shortcutMatches(event, combos.panel)) {
        event.preventDefault();
        setPanelOpen((value) => !value);
        return;
      }
      if (shortcutMatches(event, combos.chats)) {
        event.preventDefault();
        setSidebarOpen((value) => !value);
        return;
      }
      if (shortcutMatches(event, combos.terminal)) {
        event.preventDefault();
        toggleTerminal();
      }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [toggleTerminal]);

  useEffect(() => {
    if (!toast) return;
    const timer = window.setTimeout(() => setToast(null), 7000);
    return () => window.clearTimeout(timer);
  }, [toast]);

  useEffect(() => {
    let alive = true;
    (async () => {
      try {
        // First ask the license server: this also counts the open and gets the
        // latest status. Offline is fine; the last saved status stays.
        await invoke<CloudState>("cloud_sync");
      } catch {
        // Keep going; get_license uses the saved status.
      }
      try {
        const state = await invoke<LicenseState>("get_license");
        if (alive) setLicense(state);
      } catch (error) {
        if (alive) {
          setLicense({
            active: false,
            reason: String(error),
            license: null,
            key_hint: null,
            path: "",
            attempts: [],
          });
        }
      }
    })();
    return () => {
      alive = false;
    };
  }, []);

  // Ask the license server again every minute while Shaurya runs, so a hold
  // or an expired license locks the app. Offline answers change nothing.
  useEffect(() => {
    if (!license?.active) return;
    let alive = true;
    const timer = window.setInterval(() => {
      void (async () => {
        try {
          await invoke<CloudState>("cloud_sync");
          const state = await invoke<LicenseState>("get_license");
          if (alive) setLicense(state);
        } catch {
          // Offline or server hiccup: keep the current license.
        }
      })();
    }, 60000);
    return () => {
      alive = false;
      window.clearInterval(timer);
    };
  }, [license?.active]);

  useEffect(() => {
    if (!license?.active) return;
    let alive = true;
    (async () => {
      try {
        const [view, current, saved, savedProjects] = await Promise.all([
          invoke<SettingsView>("get_settings"),
          invoke<WorkspaceInfo | null>("get_workspace"),
          invoke<SessionSummary[]>("list_sessions"),
          invoke<Project[]>("list_projects"),
        ]);
        if (!alive) return;
        setSettings(view);
        setSessions(saved);
        setProjects(savedProjects);
        if (current) {
          setWorkspace(current);
          setTree(current);
          const tab = createTab(current.path);
          setTabs([tab]);
          setActiveTabId(tab.id);
        } else {
          // Reopen the last project and its newest chat, the way a desktop app
          // picks up where it left off.
          const recent = savedProjects
            .filter((project) => !project.archived)
            .sort((left, right) => right.opened_at - left.opened_at)[0];
          if (recent) {
            try {
              const info = await invoke<WorkspaceInfo>("open_project", { path: recent.path });
              if (!alive) return;
              setWorkspace(info);
              setTree(info);
              const latest = saved
                .filter(
                  (session) =>
                    session.runs > 0 &&
                    (session.main_root === recent.path || session.root === recent.path),
                )
                .sort((left, right) => right.updated_at - left.updated_at)[0];
              let opened: AgentTab | null = null;
              if (latest) {
                try {
                  const stored = await invoke<StoredSession>("load_session", { id: latest.id });
                  let root = stored.root;
                  let worktree = stored.worktree;
                  try {
                    await invoke<WorkspaceInfo>("get_tree", { root });
                  } catch {
                    root = stored.main_root;
                    worktree = null;
                  }
                  opened = {
                    id: stored.id,
                    title: stored.title,
                    createdAt: stored.created_at || Date.now(),
                    root,
                    mainRoot: stored.main_root,
                    worktree,
                    runs: (stored.runs ?? []).map((run) => ({ ...run, running: false })),
                    runningId: null,
                  };
                } catch {
                  opened = null;
                }
              }
              if (!alive) return;
              const tab = opened ?? createTab(info.path);
              setTabs([tab]);
              setActiveTabId(tab.id);
            } catch {
              // The folder is gone: the Projects page stays.
            }
          }
        }
        if (!hasReadyProvider(view)) {
          setShowSettings(true);
        }
      } catch (error) {
        if (alive) setToast(String(error));
      }
    })();
    return () => {
      alive = false;
    };
  }, [license?.active]);

  useEffect(() => {
    if (!license?.active) return;
    let alive = true;
    const unlisten = listen<{ downloaded: number; total: number | null }>(
      "update-progress",
      (event) => {
        const { downloaded, total } = event.payload;
        if (alive && total && total > 0) {
          setUpdatePercent(Math.min(100, Math.round((downloaded / total) * 100)));
        }
      },
    );
    const timer = window.setTimeout(() => {
      void invoke<UpdateInfo>("check_for_update")
        .then((info) => {
          if (alive && info.available) setUpdateInfo(info);
        })
        .catch(() => {
          // No update link yet, or the Mac is offline. Try again on the next start.
        });
    }, 2500);
    return () => {
      alive = false;
      window.clearTimeout(timer);
      void unlisten.then((stop) => stop());
    };
  }, [license?.active, settings?.update_url]);

  const installUpdate = async () => {
    setUpdateBusy(true);
    setUpdateError(null);
    setUpdatePercent(null);
    try {
      await invoke("install_update");
    } catch (caught) {
      setUpdateError(String(caught));
      setUpdateBusy(false);
    }
  };

  useEffect(() => {
    if (!activeRoot) {
      setTree(null);
      setGitInfo(null);
      return;
    }
    let alive = true;
    void invoke<WorkspaceInfo>("get_tree", { root: activeRoot })
      .then((info) => {
        if (alive) setTree(info);
      })
      .catch(() => undefined);
    void invoke<GitInfo>("git_info", { root: activeRoot })
      .then((info) => {
        if (alive) setGitInfo(info);
      })
      .catch(() => undefined);
    return () => {
      alive = false;
    };
  }, [activeRoot]);

  useEffect(() => {
    if (!activeRoot) {
      setSkills([]);
      return;
    }
    let alive = true;
    void invoke<Skill[]>("list_skills", { root: activeRoot })
      .then((list) => {
        if (alive) setSkills(list);
      })
      .catch(() => undefined);
    return () => {
      alive = false;
    };
  }, [activeRoot]);

  useEffect(() => {
    if (!workspace) {
      setMainGit(null);
      return;
    }
    let alive = true;
    void invoke<GitInfo>("git_info", { root: workspace.path })
      .then((info) => {
        if (alive) setMainGit(info);
      })
      .catch(() => undefined);
    return () => {
      alive = false;
    };
  }, [workspace]);

  const refreshTree = useCallback(async (root?: string) => {
    const target =
      root ?? tabsRef.current.find((tab) => tab.id === activeTabIdRef.current)?.root;
    if (!target) return;
    try {
      const info = await invoke<WorkspaceInfo>("get_tree", { root: target });
      setTree(info);
    } catch {
      // The folder can disappear while a worktree is being removed.
    }
  }, []);

  const refreshGit = useCallback(async (root?: string) => {
    const target =
      root ?? tabsRef.current.find((tab) => tab.id === activeTabIdRef.current)?.root;
    if (!target) return;
    try {
      setGitInfo(await invoke<GitInfo>("git_info", { root: target }));
    } catch {
      // No Git repository is a normal state.
    }
  }, []);

  const loadSessions = useCallback(async () => {
    try {
      setSessions(await invoke<SessionSummary[]>("list_sessions"));
    } catch (error) {
      setToast(String(error));
    }
  }, []);

  const contextPaths = useMemo(() => {
    const out: ContextPath[] = [];
    if (tree) flattenPaths(tree.tree, out);
    return out;
  }, [tree]);

  const terminalExcerpt = useCallback(() => {
    const lines = terminalEntries.slice(-150).map((entry) => entry.text);
    return lines.join("\n") || "(no terminal output yet)";
  }, [terminalEntries]);

  const applyEvent = useCallback(
    (event: AgentEvent) => {
      const threadId = event.thread_id;
      const tabNow = tabsRef.current.find((tab) => tab.id === threadId);
      if (!tabNow) return;

      switch (event.type) {
        case "run_started":
          setTabs((previous) =>
            updateRun(previous, threadId, event.run_id, event.prompt, event.mode, (run) => ({
              ...run,
              prompt: event.prompt,
              mode: event.mode,
              running: true,
            })),
          );
          return;

        case "step":
          setTabs((previous) =>
            updateRun(previous, threadId, event.run_id, "", "", (run) => {
              if (event.status === "started") {
                return {
                  ...run,
                  items: [
                    ...run.items,
                    {
                      kind: "step",
                      id: makeId("step"),
                      specialist: event.specialist,
                      status: "started",
                      detail: event.detail,
                    },
                  ],
                };
              }
              let target = -1;
              run.items.forEach((item, index) => {
                if (
                  item.kind === "step" &&
                  item.specialist === event.specialist &&
                  item.status === "started"
                ) {
                  target = index;
                }
              });
              if (target === -1) return run;
              const items = [...run.items];
              const item = items[target];
              if (item.kind === "step") {
                items[target] = { ...item, status: "finished", detail: event.detail };
              }
              return { ...run, items };
            }),
          );
          return;

        case "text_delta":
          setTabs((previous) =>
            updateRun(previous, threadId, event.run_id, "", "", (run) => ({
              ...run,
              items: appendText(run.items, event.run_id, event.delta),
            })),
          );
          return;

        case "reasoning":
          setTabs((previous) =>
            updateRun(previous, threadId, event.run_id, "", "", (run) => ({
              ...run,
              items: appendReasoning(run.items, event.run_id, event.delta),
            })),
          );
          return;

        case "text_reset":
          setTabs((previous) =>
            updateRun(previous, threadId, event.run_id, "", "", (run) => ({
              ...run,
              items: clearReasoning(clearText(run.items, event.run_id)),
            })),
          );
          return;

        case "plan":
          setTabs((previous) =>
            updateRun(previous, threadId, event.run_id, "", "", (run) => ({
              ...run,
              items: [...run.items, { kind: "plan", id: makeId("plan"), plan: event.plan }],
            })),
          );
          return;

        case "notice":
          setTabs((previous) =>
            updateRun(previous, threadId, event.run_id, "", "", (run) => ({
              ...run,
              items: [...run.items, { kind: "notice", id: makeId("notice"), text: event.text }],
            })),
          );
          return;

        case "screenshot":
          setTabs((previous) =>
            updateRun(previous, threadId, event.run_id, "", "", (run) => ({
              ...run,
              items: [
                ...run.items,
                { kind: "screenshot", id: makeId("shot"), path: event.path, data: event.data },
              ],
            })),
          );
          return;

        case "exit_plan":
          setTabs((previous) =>
            updateRun(previous, threadId, event.run_id, "", "", (run) => ({
              ...run,
              items: [
                ...run.items,
                { kind: "exit_plan", id: makeId("exitplan"), plan: event.plan },
              ],
            })),
          );
          return;

        case "tool_call":
          setTabs((previous) =>
            updateRun(previous, threadId, event.run_id, "", "", (run) => ({
              ...run,
              items: [
                ...run.items,
                {
                  kind: "tool",
                  id: event.id,
                  name: event.name,
                  args: event.args,
                  pending: true,
                },
              ],
            })),
          );
          return;

        case "tool_result":
          setTabs((previous) =>
            updateRun(previous, threadId, event.run_id, "", "", (run) => ({
              ...run,
              items: updateTool(run.items, event.id, (item) => ({
                ...item,
                ok: event.ok,
                output: event.output,
                pending: false,
              })),
            })),
          );
          return;

        case "diff": {
          const firstDiff = !tabNow.runs.find((run) => run.id === event.run_id)?.hasDiff;
          const diff: DiffInfo = {
            path: event.path,
            diff: event.diff,
            added: event.added,
            removed: event.removed,
            before: event.before,
            after: event.after,
          };

          setTabs((previous) =>
            updateRun(previous, threadId, event.run_id, "", "", (run) => {
              let attached = false;
              const items = run.items.map((item) => {
                if (
                  !attached &&
                  item.kind === "tool" &&
                  typeof item.args.path === "string" &&
                  item.args.path === event.path &&
                  !item.diff
                ) {
                  attached = true;
                  return { ...item, diff };
                }
                return item;
              });
              if (!attached) {
                items.push({
                  kind: "tool",
                  id: makeId("diff"),
                  name: "edit_file",
                  args: { path: event.path },
                  pending: false,
                  ok: true,
                  diff,
                });
              }
              return { ...run, items, hasDiff: true };
            }),
          );

          const key = `${tabNow.id}:${event.run_id}:${event.path}`;
          setEditorTabs((previous) => {
            const refreshed = previous.map((tab) =>
              tab.kind === "file" &&
              tab.path === event.path &&
              tab.root === tabNow.root &&
              tab.content === tab.saved
                ? { ...tab, content: event.after, saved: event.after }
                : tab,
            );
            if (refreshed.some((tab) => tab.key === key)) {
              return refreshed.map((tab) =>
                tab.key === key && tab.kind === "diff"
                  ? { ...tab, before: event.before, after: event.after, turnId: event.turn_id }
                  : tab,
              );
            }
            return [
              ...refreshed,
              {
                key,
                kind: "diff",
                path: event.path,
                root: tabNow.root,
                before: event.before,
                after: event.after,
                turnId: event.turn_id,
                runId: event.run_id,
              },
            ];
          });
          if (firstDiff && activeTabIdRef.current === threadId) {
            setActiveEditorKey(key);
            setPanelTab("files");
            setPanelOpen(true);
          }
          return;
        }

        case "artifact":
          setTabs((previous) =>
            updateRun(previous, threadId, event.run_id, "", "", (run) => ({
              ...run,
              items: [
                ...run.items,
                {
                  kind: "artifact",
                  id: makeId("artifact"),
                  name: event.name,
                  path: event.path,
                  artifactKind: event.kind,
                  preview: event.preview,
                },
              ],
            })),
          );
          return;

        case "hook": {
          const text = event.output.length > 900 ? `${event.output.slice(0, 900)}…` : event.output;
          setTabs((previous) =>
            updateRun(previous, threadId, event.run_id, "", "", (run) => ({
              ...run,
              items: [
                ...run.items,
                {
                  kind: "notice",
                  id: makeId("hook"),
                  text: `Hook ${event.event.replace(/_/g, " ")}${
                    event.blocked ? " stopped the tool" : ""
                  }: ${text}`,
                },
              ],
            })),
          );
          return;
        }

        case "review":
          setTabs((previous) =>
            updateRun(previous, threadId, event.run_id, "", "", (run) => ({
              ...run,
              items: [...run.items, { kind: "review", id: makeId("review"), text: event.verdict }],
            })),
          );
          return;

        case "question":
          setTabs((previous) =>
            updateRun(previous, threadId, event.run_id, "", "", (run) => ({
              ...run,
              items: [
                ...run.items,
                {
                  kind: "question",
                  id: event.id,
                  questions: event.questions,
                  pending: true,
                },
              ],
            })),
          );
          return;

        case "sponsored":
          setTabs((previous) =>
            updateRun(previous, threadId, event.run_id, "", "", (run) => ({
              ...run,
              items: [...run.items, { kind: "sponsored", id: makeId("ad"), text: event.text }],
            })),
          );
          return;

        case "provider_notice": {
          const reason =
            event.reason.length > 240 ? `${event.reason.slice(0, 240)}…` : event.reason;
          const text =
            event.from === event.to
              ? `${event.to}: ${reason}`
              : `Switched from ${event.from} to ${event.to}: ${reason}`;
          setTabs((previous) =>
            updateRun(previous, threadId, event.run_id, "", "", (run) => {
              // One notice per switch: when the same provider keeps failing
              // on every step, the chat shows it once, not twenty times.
              const lastNotice = [...run.items].reverse().find((item) => item.kind === "notice");
              if (lastNotice && lastNotice.kind === "notice" && lastNotice.text === text) {
                return run;
              }
              return {
                ...run,
                items: [...run.items, { kind: "notice", id: makeId("notice"), text }],
              };
            }),
          );
          return;
        }

        case "run_finished": {
          const prompt = tabNow.runs.find((run) => run.id === event.run_id)?.prompt ?? "";
          setTabs((previous) =>
            updateRun(previous, threadId, event.run_id, "", "", (run) => {
              const hasText = run.items.some(
                (item) => item.kind === "text" && item.content.trim() !== "",
              );
              const items =
                !hasText && event.summary.trim()
                  ? [
                      ...run.items,
                      { kind: "text" as const, id: makeId("summary"), content: event.summary },
                    ]
                  : run.items;
              return {
                ...run,
                running: false,
                turnId: event.turn_id,
                provider: event.provider,
                model: event.model,
                stats: {
                  prompt_tokens: event.prompt_tokens,
                  completion_tokens: event.completion_tokens,
                  total_tokens: event.total_tokens,
                  failovers: event.failovers,
                  context_tokens: event.context_tokens,
                  context_used: event.context_used,
                },
                items,
              };
            }).map((tab) =>
              tab.id !== threadId
                ? tab
                : {
                    ...tab,
                    runningId: tab.runningId === event.run_id ? null : tab.runningId,
                    title:
                      tab.title === "New chat" && prompt
                        ? firstLineTitle(prompt)
                        : tab.title,
                  },
            ),
          );
          setEditorTabs((previous) =>
            previous.map((tab) =>
              tab.kind === "diff" && tab.runId === event.run_id && !tab.turnId
                ? { ...tab, turnId: event.turn_id }
                : tab,
            ),
          );
          void refreshTree(tabNow.root);
          if (activeTabIdRef.current === threadId) void refreshGit(tabNow.root);
          void loadSessions();
          return;
        }

        case "error":
          setTabs((previous) =>
            updateRun(previous, threadId, event.run_id, "", "", (run) => ({
              ...run,
              running: false,
              error: event.message,
            })).map((tab) =>
              tab.id === threadId && tab.runningId === event.run_id
                ? { ...tab, runningId: null }
                : tab,
            ),
          );
          return;

        case "cancelled":
          setTabs((previous) =>
            updateRun(previous, threadId, event.run_id, "", "", (run) => ({
              ...run,
              running: false,
              cancelled: true,
            })).map((tab) =>
              tab.id === threadId && tab.runningId === event.run_id
                ? { ...tab, runningId: null }
                : tab,
            ),
          );
          return;

        default:
          return;
      }
    },
    [refreshTree, refreshGit, loadSessions],
  );

  useEffect(() => {
    const unlistenAgent = listen<AgentEvent>("agent:event", (event) => {
      applyEvent(event.payload);
    });
    const unlistenLine = listen<TerminalLine>("terminal:line", (event) => {
      setTerminalEntries((previous) => {
        const next = [
          ...previous,
          {
            id: makeId("line"),
            text: event.payload.line,
            stream: event.payload.stream,
          },
        ];
        return next.length > 3000 ? next.slice(next.length - 3000) : next;
      });
    });
    const unlistenExit = listen<TerminalExit>("terminal:exit", (event) => {
      setTerminalRunning(false);
      setTerminalEntries((previous) => [
        ...previous,
        {
          id: makeId("exit"),
          text: event.payload.timed_out
            ? "Command timed out."
            : `Process exited with code ${event.payload.code}.`,
          stream: "meta",
        },
      ]);
    });

    return () => {
      void unlistenAgent.then((unlisten) => unlisten());
      void unlistenLine.then((unlisten) => unlisten());
      void unlistenExit.then((unlisten) => unlisten());
    };
  }, [applyEvent]);

  useEffect(() => {
    if (sidebarOpen) void loadSessions();
  }, [sidebarOpen, loadSessions]);

  useEffect(() => {
    if (!settings) return;
    const timer = window.setTimeout(() => {
      for (const tab of tabsRef.current) {
        if (tab.runs.length === 0) continue;
        const last = [...tab.runs].reverse().find((run) => run.provider);
        const tokens = tab.runs.reduce(
          (sum, run) => sum + (run.stats?.total_tokens ?? 0),
          0,
        );
        const session: StoredSession = {
          id: tab.id,
          title: tab.title,
          root: tab.root,
          main_root: tab.mainRoot,
          worktree: tab.worktree,
          created_at: tab.createdAt,
          updated_at: Date.now(),
          runs: tab.runs,
          provider: last?.provider ?? "",
          model: last?.model ?? "",
          tokens,
        };
        void invoke("save_session", { session }).catch(() => undefined);
      }
    }, 1000);
    return () => window.clearTimeout(timer);
  }, [tabs, settings]);

  const updateSettings = useCallback(async (next: Settings) => {
    try {
      const view = await invoke<SettingsView>("save_settings", { settings: next });
      setSettings(view);
    } catch (error) {
      setToast(String(error));
      throw error;
    }
  }, []);

  const refreshProjects = useCallback(async () => {
    try {
      setProjects(await invoke<Project[]>("list_projects"));
    } catch (error) {
      setToast(String(error));
    }
  }, []);

  const startProject = useCallback(
    async (info: WorkspaceInfo) => {
      for (const tab of tabsRef.current) {
        if (tab.runningId) void invoke("cancel_run", { runId: tab.runningId }).catch(() => undefined);
      }
      for (const shell of terminalTabs) {
        if (shell.kind === "shell") void invoke("pty_kill", { id: shell.id }).catch(() => undefined);
      }
      setWorkspace(info);
      setTree(info);
      const tab = createTab(info.path);
      setTabs([tab]);
      setQueues({});
      setQueuePaused({});
      setPlanModes({});
      setActiveTabId(tab.id);
      setEditorTabs([]);
      setActiveEditorKey(null);
      setTerminalTabs([{ id: "agent", kind: "agent", title: "Agent output", cwd: "" }]);
      setActiveTerminalId("agent");
      setTerminalEntries([]);
      setSidebarOpen(true);
      setPanelOpen(false);
      setToast(null);
      await Promise.all([loadSessions(), refreshProjects()]);
    },
    [terminalTabs, loadSessions, refreshProjects],
  );

  const openFolder = useCallback(async () => {
    try {
      const selected = await open({
        directory: true,
        multiple: false,
        title: "Add Project Folder",
      });
      if (typeof selected !== "string") return;
      setBusyProject(selected);
      const info = await invoke<WorkspaceInfo>("add_project", { path: selected });
      await startProject(info);
    } catch (error) {
      setToast(String(error));
    } finally {
      setBusyProject(null);
    }
  }, [startProject]);

  const openProject = useCallback(
    async (path: string) => {
      setBusyProject(path);
      try {
        const info = await invoke<WorkspaceInfo>("open_project", { path });
        await startProject(info);
      } catch (error) {
        setToast(String(error));
        await refreshProjects();
      } finally {
        setBusyProject(null);
      }
    },
    [startProject, refreshProjects],
  );

  const closeProject = useCallback(async () => {
    try {
      await invoke("close_project");
    } catch (error) {
      setToast(String(error));
    }
    setWorkspace(null);
    setTree(null);
    setTabs([]);
    setQueues({});
    setQueuePaused({});
    setPlanModes({});
    setActiveTabId("");
    setEditorTabs([]);
    setActiveEditorKey(null);
    setPanelOpen(false);
    setTerminalTabs([{ id: "agent", kind: "agent", title: "Agent output", cwd: "" }]);
    setActiveTerminalId("agent");
    setTerminalEntries([]);
    await refreshProjects();
  }, [refreshProjects]);

  const archiveProject = useCallback(
    async (path: string, archived: boolean) => {
      try {
        const list = await invoke<Project[]>("archive_project", { path, archived });
        setProjects(list);
        if (archived && workspace?.path === path) {
          await closeProject();
        } else {
          setToast(
            archived
              ? "Project archived. The folder stays on disk."
              : "Project restored.",
          );
        }
      } catch (error) {
        setToast(String(error));
      }
    },
    [workspace, closeProject],
  );

  const removeProject = useCallback(
    async (path: string) => {
      const confirmed = await confirmDialog(
        "Remove this project from the list? The folder and its files stay on disk.",
        { title: "Remove project", kind: "warning" },
      );
      if (!confirmed) return;
      try {
        setProjects(await invoke<Project[]>("remove_project", { path }));
        if (workspace?.path === path) await closeProject();
      } catch (error) {
        setToast(String(error));
      }
    },
    [workspace, closeProject],
  );

  const newTab = useCallback(() => {
    if (!workspace) return;
    const existing = tabsRef.current.find(
      (tab) => tab.mainRoot === workspace.path && tab.runs.length === 0 && !tab.runningId,
    );
    if (existing) {
      setActiveTabId(existing.id);
      setActiveEditorKey(null);
      return;
    }
    const tab = createTab(workspace.path);
    setTabs((previous) => [...previous, tab]);
    setActiveTabId(tab.id);
    setActiveEditorKey(null);
  }, [workspace]);

  const closeTab = useCallback(
    async (id: string) => {
      const tab = tabsRef.current.find((item) => item.id === id);
      if (!tab) return;
      if (tab.runningId) void invoke("cancel_run", { runId: tab.runningId }).catch(() => undefined);
      if (tab.worktree) {
        const confirmed = await confirmDialog(
          "Discard this worktree? Unmerged changes will be lost.",
          { title: "Close isolated chat", kind: "warning" },
        );
        if (!confirmed) return;
        try {
          await invoke("worktree_remove", {
            root: tab.mainRoot,
            worktree: tab.worktree.path,
            force: true,
          });
        } catch (error) {
          setToast(String(error));
          return;
        }
      }
      setEditorTabs((previous) => previous.filter((item) => item.root !== tab.root));
      setQueues((previous) => {
        const next = { ...previous };
        delete next[id];
        return next;
      });
      setQueuePaused((previous) => {
        const next = { ...previous };
        delete next[id];
        return next;
      });
      setPlanModes((previous) => {
        const next = { ...previous };
        delete next[id];
        return next;
      });
      const remaining = tabsRef.current.filter((item) => item.id !== id);
      if (remaining.length === 0 && workspace) {
        const fresh = createTab(workspace.path);
        setTabs([fresh]);
        setActiveTabId(fresh.id);
      } else {
        setTabs(remaining);
        if (activeTabIdRef.current === id && remaining[0]) {
          setActiveTabId(remaining[0].id);
        }
      }
    },
    [workspace],
  );

  const createWorktree = useCallback(async () => {
    const tab = tabsRef.current.find((item) => item.id === activeTabIdRef.current);
    if (!tab || tab.worktree) return;
    try {
      const info = await invoke<WorktreeInfo>("worktree_create", {
        root: tab.mainRoot,
        label: tab.title,
      });
      setTabs((previous) =>
        previous.map((item) =>
          item.id === tab.id ? { ...item, worktree: info, root: info.path } : item,
        ),
      );
      setEditorTabs((previous) => previous.filter((item) => item.root !== tab.root));
      setActiveEditorKey(null);
      setToast(`Isolated in worktree ${info.branch}.`);
      setGitInfo(await invoke<GitInfo>("git_info", { root: info.path }));
    } catch (error) {
      setToast(String(error));
    }
  }, []);

  const removeWorktree = useCallback(async () => {
    const tab = tabsRef.current.find((item) => item.id === activeTabIdRef.current);
    if (!tab?.worktree) return;
    const confirmed = await confirmDialog(
      "Discard this worktree? Unmerged changes will be lost.",
      { title: "Discard worktree", kind: "warning" },
    );
    if (!confirmed) return;
    try {
      await invoke("worktree_remove", {
        root: tab.mainRoot,
        worktree: tab.worktree.path,
        force: true,
      });
      setTabs((previous) =>
        previous.map((item) =>
          item.id === tab.id ? { ...item, worktree: null, root: item.mainRoot } : item,
        ),
      );
      setEditorTabs((previous) => previous.filter((item) => item.root !== tab.root));
      setActiveEditorKey(null);
      setToast("Worktree removed. This chat is back in the main folder.");
      setGitInfo(await invoke<GitInfo>("git_info", { root: tab.mainRoot }));
      setMainGit(await invoke<GitInfo>("git_info", { root: tab.mainRoot }));
    } catch (error) {
      setToast(String(error));
    }
  }, []);

  const mergeWorktree = useCallback(async () => {
    const tab = tabsRef.current.find((item) => item.id === activeTabIdRef.current);
    if (!tab?.worktree) return;
    setMerging(true);
    try {
      const result = await invoke<MergeResult>("worktree_merge", {
        root: tab.mainRoot,
        worktree: tab.worktree.path,
        branch: tab.worktree.branch,
        title: tab.title,
      });
      setToast(
        result.merged
          ? `Merged ${result.branch} into the main branch.`
          : result.message,
      );
      setGitInfo(await invoke<GitInfo>("git_info", { root: tab.root }));
      setMainGit(await invoke<GitInfo>("git_info", { root: tab.mainRoot }));
      await refreshTree(tab.root);
    } catch (error) {
      setToast(String(error));
    } finally {
      setMerging(false);
    }
  }, [refreshTree]);

  const openFile = useCallback(
    async (path: string) => {
      const tab = tabsRef.current.find((item) => item.id === activeTabIdRef.current);
      if (!tab) return;
      const key = `${tab.root}:${path}`;
      const existing = editorTabs.find((item) => item.key === key);
      if (existing) {
        setActiveEditorKey(key);
        return;
      }
      try {
        const file = await invoke<FilePreview>("read_file_content", {
          root: tab.root,
          path,
        });
        setEditorTabs((previous) => [
          ...previous,
          {
            key,
            kind: "file",
            path,
            root: tab.root,
            content: file.content,
            saved: file.content,
            truncated: file.truncated,
          },
        ]);
        setActiveEditorKey(key);
        setPanelTab("files");
        setPanelOpen(true);
      } catch (error) {
        setToast(String(error));
      }
    },
    [editorTabs],
  );

  const closeEditorTab = useCallback((key: string) => {
    setEditorTabs((previous) => previous.filter((tab) => tab.key !== key));
  }, []);

  const changeFile = useCallback((tab: FileTab, content: string) => {
    setEditorTabs((previous) =>
      previous.map((item) =>
        item.key === tab.key && item.kind === "file" ? { ...item, content } : item,
      ),
    );
  }, []);

  const saveFile = useCallback(
    async (tab: FileTab) => {
      if (tab.truncated) {
        setToast("This file is truncated in the view. Save is disabled.");
        return;
      }
      setSavingKey(tab.key);
      try {
        await invoke("save_file_content", {
          root: tab.root,
          path: tab.path,
          content: tab.content,
        });
        setEditorTabs((previous) =>
          previous.map((item) =>
            item.key === tab.key && item.kind === "file"
              ? { ...item, saved: item.content }
              : item,
          ),
        );
        setToast(`Saved ${tab.path}.`);
        await refreshTree(tab.root);
      } catch (error) {
        setToast(String(error));
      } finally {
        setSavingKey(null);
      }
    },
    [refreshTree],
  );

  const undoRun = useCallback(
    async (run: Run) => {
      const tab =
        tabsRef.current.find((item) => item.runs.some((entry) => entry.id === run.id)) ??
        tabsRef.current.find((item) => item.id === activeTabIdRef.current);
      if (!tab || !run.turnId) return;
      try {
        const result = await invoke<UndoResult>("undo_turn", {
          turnId: run.turnId,
          root: tab.root,
        });
        setTabs((previous) =>
          previous.map((item) =>
            item.id !== tab.id
              ? item
              : {
                  ...item,
                  runs: item.runs.map((entry) =>
                    entry.id === run.id
                      ? {
                          ...entry,
                          undone: result.errors.length === 0,
                          undoMessage:
                            result.errors.length > 0
                              ? result.errors.join(" · ")
                              : `Restored ${result.restored.length} file${
                                  result.restored.length === 1 ? "" : "s"
                                }.`,
                        }
                      : entry,
                  ),
                },
          ),
        );
        setEditorTabs((previous) =>
          previous.filter((item) => !(item.kind === "diff" && item.turnId === run.turnId)),
        );
        if (result.errors.length === 0) {
          setToast(`Restored ${result.restored.length} file${result.restored.length === 1 ? "" : "s"}.`);
        } else {
          setToast(result.errors.join(" · "));
        }
        await refreshTree(tab.root);
      } catch (error) {
        setToast(String(error));
      }
    },
    [refreshTree],
  );

  const answerQuestion = useCallback(
    async (
      runId: string,
      item: Extract<ChatItem, { kind: "question" }>,
      answers: string[][],
    ) => {
      const tabId = activeTabIdRef.current;
      if (!tabId) return;
      const skipped = answers.every((list) => list.length === 0);
      setTabs((previous) =>
        previous.map((tab) =>
          tab.id !== tabId
            ? tab
            : {
                ...tab,
                runs: tab.runs.map((run) =>
                  run.id !== runId
                    ? run
                    : {
                        ...run,
                        items: run.items.map((entry) =>
                          entry.kind === "question" && entry.id === item.id
                            ? { ...entry, pending: false, skipped, answers }
                            : entry,
                        ),
                      },
                ),
              },
        ),
      );
      try {
        await invoke("answer_question", {
          id: item.id,
          answers: {
            skipped,
            answers: item.questions.map((question, index) => ({
              question: question.question,
              answers: answers[index] ?? [],
            })),
          },
        });
      } catch {
        // The run ended before the answer arrived.
      }
    },
    [],
  );

  const acceptDiff = useCallback((tab: DiffTab) => {
    setEditorTabs((previous) =>
      previous.map((item) =>
        item.key === tab.key && item.kind === "diff" ? { ...item, accepted: true } : item,
      ),
    );
    setToast(`Kept the change to ${tab.path}.`);
  }, []);

  const rejectDiff = useCallback(
    async (tab: DiffTab) => {
      try {
        const result = await invoke<UndoResult>("reject_file_change", {
          turnId: tab.turnId,
          path: tab.path,
          root: tab.root,
        });
        if (result.errors.length > 0) {
          setToast(result.errors.join(" · "));
          return;
        }
        setEditorTabs((previous) => previous.filter((item) => item.key !== tab.key));
        setToast(`Rejected the change to ${tab.path}.`);
        await refreshTree(tab.root);
        const fileTab = editorTabs.find(
          (item) => item.kind === "file" && item.path === tab.path && item.root === tab.root,
        );
        if (fileTab) {
          const file = await invoke<FilePreview>("read_file_content", {
            root: tab.root,
            path: tab.path,
          });
          setEditorTabs((previous) =>
            previous.map((item) =>
              item.key === fileTab.key && item.kind === "file"
                ? { ...item, content: file.content, saved: file.content }
                : item,
            ),
          );
        }
      } catch (error) {
        setToast(String(error));
      }
    },
    [editorTabs, refreshTree],
  );

  const undoDiff = useCallback(
    (tab: DiffTab) => {
      const owner = tabsRef.current.find((item) => item.runs.some((run) => run.id === tab.runId));
      const run = owner?.runs.find((item) => item.id === tab.runId);
      if (run) void undoRun(run);
    },
    [undoRun],
  );

  const openDiff = useCallback((diff: DiffInfo, runId: string) => {
    const tab =
      tabsRef.current.find((item) => item.runs.some((run) => run.id === runId)) ??
      tabsRef.current.find((item) => item.id === activeTabIdRef.current);
    if (!tab) return;
    const run = tab.runs.find((item) => item.id === runId);
    const key = `${tab.id}:${runId}:${diff.path}`;
    setEditorTabs((previous) =>
      previous.some((item) => item.key === key)
        ? previous
        : [
            ...previous,
            {
              key,
              kind: "diff",
              path: diff.path,
              root: tab.root,
              before: diff.before,
              after: diff.after,
              turnId: run?.turnId ?? "",
              runId,
            },
          ],
    );
    setActiveEditorKey(key);
    setPanelTab("files");
    setPanelOpen(true);
  }, []);

  const hasKey = hasReadyProvider(settings);

  const attachFiles = useCallback(async () => {
    if (attachments.length >= 9) {
      setToast("You can attach up to 9 files.");
      return;
    }
    try {
      const selected = await open({
        multiple: true,
        directory: false,
        title: "Attach files",
      });
      if (!selected) return;
      const paths = Array.isArray(selected) ? selected : [selected];
      const loaded: Attachment[] = [];
      for (const path of paths) {
        if (attachments.length + loaded.length >= 9) {
          setToast("You can attach up to 9 files.");
          break;
        }
        try {
          loaded.push(await invoke<Attachment>("read_attachment", { path }));
        } catch (error) {
          setToast(String(error));
        }
      }
      if (loaded.length === 0) return;
      setAttachments((previous) => {
        const seen = new Set(previous.map((item) => item.path));
        const merged = [...previous];
        for (const item of loaded) {
          if (merged.length >= 9) break;
          if (!seen.has(item.path)) merged.push(item);
        }
        return merged;
      });
    } catch (error) {
      setToast(String(error));
    }
  }, [attachments]);

  const removeAttachment = useCallback((path: string) => {
    setAttachments((previous) => previous.filter((item) => item.path !== path));
  }, []);

  const sendPrompt = useCallback(
    async (raw: string, options?: { mode?: string }) => {
      const tab = tabsRef.current.find((item) => item.id === activeTabIdRef.current);
      if (!tab) throw new Error("Open a project folder first.");
      if (!hasKey) throw new Error("Add a model in Settings.");
      const text = raw.trim();
      const slash = findSlashCommand(text);

      if (slash?.command.local === "clear") {
        setTabs((previous) =>
          previous.map((item) => (item.id === tab.id ? { ...item, runs: [] } : item)),
        );
        void invoke("delete_session", { id: tab.id }).catch(() => undefined);
        void loadSessions();
        return;
      }
      if (slash?.command.local === "undo") {
        const last = [...tab.runs].reverse().find((run) => run.turnId);
        if (!last) {
          setToast("No turn to undo in this tab.");
          return;
        }
        await undoRun(last);
        return;
      }
      if (
        slash?.command.local === "skills" ||
        slash?.command.local === "mcp" ||
        slash?.command.local === "hooks"
      ) {
        setSetupTab(slash.command.local);
        return;
      }
      if (slash?.command.local === "goal") {
        const goal = slash.rest;
        setChatMeta((previous) => {
          const next = { ...previous, [tab.id]: { ...previous[tab.id], goal } };
          saveChatMeta(next);
          return next;
        });
        setToast(goal ? "Goal set for this chat." : "Goal cleared.");
        return;
      }
      if (slash?.command.local === "compact") {
        const compacted = compactRuns(tab.runs);
        if (!compacted) {
          setToast("This chat is short. Nothing to compact.");
          return;
        }
        setTabs((previous) =>
          previous.map((item) =>
            item.id === tab.id ? { ...item, runs: compacted.runs } : item,
          ),
        );
        setToast(
          `Compacted ${compacted.removed} earlier turn${
            compacted.removed === 1 ? "" : "s"
          } into one recap.`,
        );
        return;
      }
      if (slash?.command.local === "redo") {
        const last = [...tab.runs].reverse().find((run) => run.undone && run.turnId);
        if (!last) {
          setToast("Nothing to redo in this tab.");
          return;
        }
        try {
          const result = await invoke<UndoResult>("redo_turn", {
            turnId: last.turnId,
            root: tab.root,
          });
          setTabs((previous) =>
            previous.map((item) =>
              item.id !== tab.id
                ? item
                : {
                    ...item,
                    runs: item.runs.map((entry) =>
                      entry.id === last.id
                        ? {
                            ...entry,
                            undone: result.errors.length > 0,
                            undoMessage:
                              result.errors.length > 0
                                ? result.errors.join(" · ")
                                : `Re-applied ${result.restored.length} file${
                                    result.restored.length === 1 ? "" : "s"
                                  }.`,
                          }
                        : entry,
                    ),
                  },
            ),
          );
          await refreshTree(tab.root);
          if (result.errors.length > 0) {
            setToast(result.errors.join(" · "));
          } else {
            setToast(
              `Re-applied ${result.restored.length} file${
                result.restored.length === 1 ? "" : "s"
              }.`,
            );
          }
        } catch (error) {
          setToast(String(error));
        }
        return;
      }

      const mode =
        options?.mode ?? slash?.command.mode ?? (planModes[tab.id] ? "plan" : "");
      const body = slash
        ? slash.rest
          ? `${slash.command.prompt}\n\nExtra detail: ${slash.rest}`
          : slash.command.prompt
        : text;

      const known = new Set(contextPaths.map((entry) => entry.path));
      const tokens = Array.from(text.matchAll(/@([A-Za-z0-9_./-]+)/g)).map((match) => match[1]);
      const paths = [...new Set(tokens.filter((token) => known.has(token)))];
      const wantsTerminal = tokens.includes("terminal");

      let prompt = body;
      if (paths.length > 0 || wantsTerminal) {
        let context = "";
        if (paths.length > 0) {
          context += await invoke<string>("gather_context", { root: tab.root, paths });
        }
        if (wantsTerminal) {
          context += `\n\n## Terminal output\n\`\`\`\n${terminalExcerpt()}\n\`\`\`\n`;
        }
        prompt = `${body}\n\n# Attached context\n${context}`;
      }

      const textFiles = attachments.filter((file) => file.kind !== "image");
      const imageFiles = attachments.filter((file) => file.kind === "image");
      if (textFiles.length > 0) {
        const blocks = textFiles
          .map(
            (file) =>
              `## ${file.name}${file.clipped ? " (clipped)" : ""}\nPath: ${file.path}\n\`\`\`\n${file.text}\n\`\`\``,
          )
          .join("\n\n");
        prompt = `${prompt}\n\n# Attached files\n${blocks}`;
      }

      const images = imageFiles.map((file) => ({
        media_type: file.media_type,
        data: file.data_url.split(",")[1] ?? "",
      }));

      const enabled = chatMeta[tab.id]?.skills ?? [];
      const chosen = skills.filter((skill) => enabled.includes(skill.id));
      if (chosen.length > 0) {
        const blocks = chosen
          .map((skill) => `## ${skill.name}\n${skill.body.slice(0, 12_000)}`)
          .join("\n\n");
        prompt = `${prompt}\n\n# Skills\nFollow these skills when the request matches them.\n\n${blocks}`;
      }

      const goal = chatMeta[tab.id]?.goal;
      if (goal) {
        prompt = `${prompt}\n\n# Definition of done\n${goal}`;
      }

      const id = await invoke<string>("run_agent", {
        threadId: tab.id,
        prompt,
        label: text,
        mode,
        root: tab.root,
        images,
        history: buildHistory(tab.runs),
      });
      setTabs((previous) =>
        previous.map((item) =>
          item.id !== tab.id
            ? item
            : {
                ...item,
                title: item.title === "New chat" && text ? firstLineTitle(text) : item.title,
                runningId: id,
                runs: item.runs.some((run) => run.id === id)
                  ? item.runs
                  : [
                      ...item.runs,
                      { id, prompt: text, mode, items: [], running: true },
                    ],
              },
        ),
      );
      setAttachments([]);
    },
    [
      contextPaths,
      hasKey,
      terminalExcerpt,
      undoRun,
      loadSessions,
      planModes,
      attachments,
      chatMeta,
      skills,
      refreshTree,
    ],
  );

  const cancelRun = useCallback(async () => {
    const tab = tabsRef.current.find((item) => item.id === activeTabIdRef.current);
    if (!tab?.runningId) return;
    try {
      await invoke("cancel_run", { runId: tab.runningId });
    } catch (error) {
      setToast(String(error));
    }
  }, []);

  const queueMessage = useCallback((text: string) => {
    const id = activeTabIdRef.current;
    const clean = text.trim();
    if (!id || !clean) return;
    setQueues((previous) => ({
      ...previous,
      [id]: [...(previous[id] ?? []), { id: makeId("queue"), text: clean }],
    }));
    setQueuePaused((previous) => ({ ...previous, [id]: false }));
  }, []);

  /// Approve a plan from plan mode: switch the tab to build and start the
  /// same request again as a normal turn.
  const approvePlan = useCallback(
    (runId: string, itemId: string) => {
      const tab = tabsRef.current.find((item) => item.id === activeTabIdRef.current);
      if (!tab) return;
      const run = tab.runs.find((entry) => entry.id === runId);
      if (!run) return;
      setPlanModes((previous) => ({ ...previous, [tab.id]: false }));
      setTabs((previous) =>
        previous.map((entry) =>
          entry.id !== tab.id
            ? entry
            : {
                ...entry,
                runs: entry.runs.map((one) =>
                  one.id !== runId
                    ? one
                    : {
                        ...one,
                        items: one.items.map((item) =>
                          item.kind === "exit_plan" && item.id === itemId
                            ? { ...item, approved: true }
                            : item,
                        ),
                      },
                ),
              },
        ),
      );
      if (tab.runningId) {
        queueMessage(run.prompt);
      } else {
        void sendPrompt(run.prompt, { mode: "" }).catch((error) => setToast(String(error)));
      }
    },
    [queueMessage, sendPrompt],
  );

  const removeQueued = useCallback((itemId: string) => {
    const id = activeTabIdRef.current;
    if (!id) return;
    setQueues((previous) => ({
      ...previous,
      [id]: (previous[id] ?? []).filter((item) => item.id !== itemId),
    }));
  }, []);

  const moveQueued = useCallback((itemId: string, direction: -1 | 1) => {
    const id = activeTabIdRef.current;
    if (!id) return;
    setQueues((previous) => {
      const list = [...(previous[id] ?? [])];
      const index = list.findIndex((item) => item.id === itemId);
      const target = index + direction;
      if (index === -1 || target < 0 || target >= list.length) return previous;
      [list[index], list[target]] = [list[target], list[index]];
      return { ...previous, [id]: list };
    });
  }, []);

  const resumeQueue = useCallback(() => {
    const id = activeTabIdRef.current;
    if (!id) return;
    setQueuePaused((previous) => ({ ...previous, [id]: false }));
  }, []);

  /// Push one queued message through now: it moves to the front of the queue
  /// and the running turn is stopped, so the queue starts it straight away.
  const pushQueued = useCallback(
    (itemId: string) => {
      const id = activeTabIdRef.current;
      if (!id) return;
      setQueuePaused((previous) => ({ ...previous, [id]: false }));
      setQueues((previous) => {
        const list = previous[id] ?? [];
        const item = list.find((entry) => entry.id === itemId);
        if (!item) return previous;
        return {
          ...previous,
          [id]: [item, ...list.filter((entry) => entry.id !== itemId)],
        };
      });
      void cancelRun();
    },
    [cancelRun],
  );

  const stopRun = useCallback(() => {
    const id = activeTabIdRef.current;
    if (id) setQueuePaused((previous) => ({ ...previous, [id]: true }));
    void cancelRun();
  }, [cancelRun]);

  const sendNow = useCallback(
    (text: string) => {
      const id = activeTabIdRef.current;
      const clean = text.trim();
      if (!id || !clean) return;
      setQueues((previous) => ({
        ...previous,
        [id]: [{ id: makeId("queue"), text: clean }, ...(previous[id] ?? [])],
      }));
      setQueuePaused((previous) => ({ ...previous, [id]: false }));
      void cancelRun();
    },
    [cancelRun],
  );

  // Once a run is active the tab owns it, so the queue lock can go.
  useEffect(() => {
    for (const tab of tabs) if (tab.runningId) startingRef.current.delete(tab.id);
  }, [tabs]);

  // Send the next queued message when the tab is idle, unless the user stopped.
  useEffect(() => {
    const tabId = activeTabId;
    if (!tabId) return;
    const tab = tabs.find((item) => item.id === tabId);
    if (!tab || tab.runningId || queuePaused[tabId]) return;
    const list = queues[tabId] ?? [];
    if (list.length === 0 || startingRef.current.has(tabId)) return;
    const next = list[0];
    startingRef.current.add(tabId);
    setQueues((previous) => ({
      ...previous,
      [tabId]: (previous[tabId] ?? []).filter((item) => item.id !== next.id),
    }));
    void sendPrompt(next.text).catch((error) => {
      startingRef.current.delete(tabId);
      setQueues((previous) => ({
        ...previous,
        [tabId]: [next, ...(previous[tabId] ?? [])],
      }));
      setToast(String(error));
    });
  }, [tabs, activeTabId, queues, queuePaused, sendPrompt]);

  const openSession = useCallback(
    async (id: string) => {
      const existing = tabsRef.current.find((tab) => tab.id === id);
      if (existing) {
        setTabs((previous) =>
          previous.filter(
            (tab) => tab.id === id || tab.runs.length > 0 || Boolean(tab.runningId),
          ),
        );
        setActiveTabId(id);
        setActiveEditorKey(null);
        return;
      }
      try {
        const stored = await invoke<StoredSession>("load_session", { id });
        if (!workspace || workspace.path !== stored.main_root) {
          setToast("Open that chat's project folder first.");
          return;
        }
        let root = stored.root;
        let worktree = stored.worktree;
        try {
          await invoke<WorkspaceInfo>("get_tree", { root });
        } catch {
          root = stored.main_root;
          worktree = null;
          setToast("The worktree for this chat is gone. Opened the main folder.");
        }
        const tab: AgentTab = {
          id: stored.id,
          title: stored.title,
          createdAt: stored.created_at || Date.now(),
          root,
          mainRoot: stored.main_root,
          worktree,
          runs: (stored.runs ?? []).map((run) => ({ ...run, running: false })),
          runningId: null,
        };
        setTabs((previous) => [
          ...previous.filter((item) => item.runs.length > 0 || Boolean(item.runningId)),
          tab,
        ]);
        setActiveTabId(tab.id);
        setActiveEditorKey(null);
      } catch (error) {
        setToast(String(error));
      }
    },
    [workspace],
  );

  const deleteSession = useCallback(
    async (id: string) => {
      const confirmed = await confirmDialog("Delete this saved chat?", {
        title: "Delete chat",
        kind: "warning",
      });
      if (!confirmed) return;
      try {
        await invoke("delete_session", { id });
        setChatMeta((previous) => {
          const next = { ...previous };
          delete next[id];
          saveChatMeta(next);
          return next;
        });
        await loadSessions();
      } catch (error) {
        setToast(String(error));
      }
    },
    [loadSessions],
  );

  const patchChatMeta = useCallback((id: string, patch: Partial<ChatMeta>) => {
    setChatMeta((previous) => {
      const next = { ...previous, [id]: { ...previous[id], ...patch } };
      saveChatMeta(next);
      return next;
    });
  }, []);

  const renameChat = useCallback(
    (id: string, title: string) => {
      const clean = title.trim();
      if (!clean) return;
      patchChatMeta(id, { title: clean });
      setTabs((previous) =>
        previous.map((tab) => (tab.id === id ? { ...tab, title: clean } : tab)),
      );
    },
    [patchChatMeta],
  );

  const pinChat = useCallback(
    (id: string, pinned: boolean) => patchChatMeta(id, { pinned }),
    [patchChatMeta],
  );

  const archiveChat = useCallback(
    (id: string, archived: boolean) => {
      patchChatMeta(id, { archived });
      setToast(archived ? "Chat archived." : "Chat restored.");
    },
    [patchChatMeta],
  );

  const forkChat = useCallback(
    async (id: string) => {
      let source: AgentTab | null = tabsRef.current.find((tab) => tab.id === id) ?? null;
      if (!source) {
        try {
          const stored = await invoke<StoredSession>("load_session", { id });
          if (!workspace || workspace.path !== stored.main_root) {
            setToast("Open that chat's project folder first.");
            return;
          }
          source = {
            id: stored.id,
            title: stored.title,
            createdAt: stored.created_at || Date.now(),
            root: stored.root,
            mainRoot: stored.main_root,
            worktree: stored.worktree,
            runs: (stored.runs ?? []).map((run) => ({ ...run, running: false })),
            runningId: null,
          };
        } catch (error) {
          setToast(String(error));
          return;
        }
      }
      const label = chatMeta[id]?.title ?? source.title;
      const tab: AgentTab = {
        ...source,
        id: makeId("thread"),
        title: `Fork of ${label}`.slice(0, 60),
        createdAt: Date.now(),
        runningId: null,
        runs: source.runs.map((run) => ({ ...run, running: false })),
      };
      setTabs((previous) => [...previous, tab]);
      setActiveTabId(tab.id);
      setActiveEditorKey(null);
      setToast("Forked this chat into a new tab.");
    },
    [workspace, chatMeta],
  );

  const createShell = useCallback(() => {
    const tab = tabsRef.current.find((item) => item.id === activeTabIdRef.current);
    if (!tab) {
      setToast("Open a project folder first.");
      return;
    }
    const id = `shell-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 6)}`;
    setTerminalTabs((previous) => [
      ...previous,
      {
        id,
        kind: "shell",
        title: `zsh ${previous.filter((item) => item.kind === "shell").length + 1}`,
        cwd: tab.root,
      },
    ]);
    setActiveTerminalId(id);
    setPanelTab("terminal");
    setPanelOpen(true);
  }, []);

  const closeShell = useCallback(
    (id: string) => {
      void invoke("pty_kill", { id }).catch(() => undefined);
      setTerminalTabs((previous) => previous.filter((item) => item.id !== id));
      if (activeTerminalId === id) setActiveTerminalId("agent");
    },
    [activeTerminalId],
  );

  const lastRun = activeTab
    ? [...activeTab.runs].reverse().find((run) => run.provider) ?? null
    : null;
  const anyRunning = tabs.some((tab) => tab.runningId !== null);

  const selectProvider = useCallback(
    async (providerId: string) => {
      if (!settings || settings.active_provider === providerId) return;
      try {
        await updateSettings({ ...settings, active_provider: providerId });
      } catch {
        // updateSettings already shows the error.
      }
    },
    [settings, updateSettings],
  );

  const toggleSidebar = useCallback(() => {
    setSidebarOpen((value) => !value);
  }, []);

  const openPanel = useCallback((tab: PanelTab) => {
    setPanelTab(tab);
    setPanelOpen(true);
  }, []);

  const toggleEditor = useCallback(() => {
    if (activeEditorTab) {
      setActiveEditorKey(null);
    } else if (editorTabs.length > 0) {
      setActiveEditorKey(editorTabs[editorTabs.length - 1].key);
      setPanelTab("files");
      setPanelOpen(true);
    } else {
      setToast("Open a file from the Files panel to edit it.");
    }
  }, [activeEditorTab, editorTabs]);

  const warning = expiryWarning(license?.license);

  if (!license) {
    return <div className="h-full bg-shell" />;
  }

  if (!license.active) {
    return (
      <ActivationScreen
        reason={license.reason}
        onActivated={(state) => {
          setExpiryDismissed(false);
          setLicense(state);
        }}
      />
    );
  }

  return (
    <div className="flex h-full flex-col overflow-hidden bg-shell text-ink">
      <Header
        workspaceName={workspace?.name}
        projectPath={workspace?.path}
        running={anyRunning}
        tabs={tabs}
        activeId={activeTabId}
        projects={projects}
        sidebarOpen={sidebarOpen}
        editorActive={Boolean(activeEditorKey)}
        terminalOpen={panelOpen && panelTab === "terminal"}
        panelOpen={panelOpen}
        canIsolate={Boolean(mainGit?.is_repo)}
        merging={merging}
        onCreateWorktree={() => void createWorktree()}
        onRemoveWorktree={() => void removeWorktree()}
        onMerge={() => void mergeWorktree()}
        onSelectTab={(id) => {
          setTabs((previous) =>
            previous.filter(
              (tab) => tab.id === id || tab.runs.length > 0 || Boolean(tab.runningId),
            ),
          );
          setActiveTabId(id);
          setActiveEditorKey(null);
        }}
        onNewTab={newTab}
        onCloseTab={(id) => void closeTab(id)}
        onOpenFolder={() => void openFolder()}
        onOpenProject={(path) => void openProject(path)}
        onArchiveProject={(path, archived) => void archiveProject(path, archived)}
        onRemoveProject={(path) => void removeProject(path)}
        onCloseProject={() => void closeProject()}
        onToggleSidebar={toggleSidebar}
        onToggleEditor={toggleEditor}
        onToggleTerminal={toggleTerminal}
        onOpenOverview={() => openPanel("overview")}
        onTogglePanel={() => setPanelOpen((value) => !value)}
      />

      {updateInfo?.available && !updateDismissed && (
        <div className="mx-2 mb-1 flex shrink-0 items-center gap-2 rounded-[10px] border border-accent/25 bg-accent/[0.06] px-3 py-1.5 text-[12px] leading-relaxed text-accentSoft">
          <Download className="h-3.5 w-3.5 shrink-0" />
          <span className="min-w-0 flex-1">
            {updateBusy
              ? updatePercent !== null
                ? `Updating Shaurya… ${updatePercent}%`
                : "Updating Shaurya…"
              : `Shaurya ${updateInfo.version} is ready. Restart to get the newest version.`}
            {updateError && <span className="ml-2 text-danger">{updateError}</span>}
          </span>
          <button
            type="button"
            onClick={() => void installUpdate()}
            disabled={updateBusy}
            className="focus-ring flex h-7 shrink-0 items-center gap-1.5 rounded-lg bg-accent px-2.5 text-[12px] font-medium text-white transition hover:bg-accentHover disabled:opacity-50"
          >
            {updateBusy && <span className="h-3 w-3 animate-spin rounded-full border-2 border-white/40 border-t-white" />}
            {updateBusy ? "Updating" : "Update now"}
          </button>
          {!updateBusy && (
            <button
              type="button"
              onClick={() => setUpdateDismissed(true)}
              title="Dismiss"
              aria-label="Dismiss update banner"
              className="grid h-4 w-4 shrink-0 place-items-center rounded transition hover:bg-accent/15"
            >
              <X className="h-3 w-3" />
            </button>
          )}
        </div>
      )}

      {warning && !expiryDismissed && (
        <div className="mx-2 mb-1 flex shrink-0 items-start gap-2 rounded-[10px] border border-[#E7D4A6] bg-[#FBF4E2] px-3 py-1.5 text-[12px] leading-relaxed text-[#7A5A12]">
          <TriangleAlert className="mt-0.5 h-3.5 w-3.5 shrink-0" />
          <span className="min-w-0 flex-1">
            {warning.detail}
          </span>
          <button
            type="button"
            onClick={() => setExpiryDismissed(true)}
            title="Dismiss"
            aria-label="Dismiss license expiry warning"
            className="mt-0.5 grid h-4 w-4 shrink-0 place-items-center rounded transition hover:bg-[#E7D4A6]/60"
          >
            <X className="h-3 w-3" />
          </button>
        </div>
      )}

      <div className="flex min-h-0 flex-1 pb-2 pr-2">
        {sidebarOpen && (
          <Sidebar
            workspace={tree ?? workspace}
            projects={projects}
            sessions={sessions}
            openTabs={tabs}
            activeSessionIds={tabs.map((tab) => tab.id)}
            activeId={activeTabId}
            chatMeta={chatMeta}
            clientName={license.license?.name ?? ""}
            onOpenLicense={() => setShowLicense(true)}
            onNewChat={newTab}
            onOpenFolder={() => void openFolder()}
            onOpenProject={(path) => void openProject(path)}
            onOpenSettings={() => setShowSettings(true)}
            onRefreshSessions={() => void loadSessions()}
            onOpenSetup={(tab) => setSetupTab(tab)}
            onOpenBrowser={() => openPanel("browser")}
            onOpenArtifact={(path) => void openFile(path)}
            onOpenSession={(id) => void openSession(id)}
            onDeleteSession={(id) => void deleteSession(id)}
            onRenameChat={renameChat}
            onPinChat={pinChat}
            onArchiveChat={archiveChat}
            onForkChat={(id) => void forkChat(id)}
          />
        )}

        <main className="relative flex min-w-0 flex-1 flex-col overflow-hidden rounded-[18px] border border-line bg-workspace shadow-float">
          {workspace ? (
            <>
              <div className="flex min-h-0 flex-1 flex-col">
                <ChatPane
                  runs={activeTab?.runs ?? []}
                  runningId={activeTab?.runningId ?? null}
                  workspace={tree ?? workspace}
                  hasKey={hasKey}
                  settings={settings}
                  contextPaths={contextPaths}
                  queue={queues[activeTab?.id ?? ""] ?? []}
                  queuePaused={Boolean(queuePaused[activeTab?.id ?? ""])}
                  plan={Boolean(planModes[activeTab?.id ?? ""])}
                  attachments={attachments}
                  goal={chatMeta[activeTab?.id ?? ""]?.goal || null}
                  onClearGoal={() => {
                    const id = activeTab?.id;
                    if (id) patchChatMeta(id, { goal: "" });
                  }}
                  onAttach={() => void attachFiles()}
                  onRemoveAttachment={removeAttachment}
                  onOpenDiff={openDiff}
                  onOpenArtifact={(path) => void openFile(path)}
                  onAnswerQuestion={(runId, item, answers) =>
                    void answerQuestion(runId, item, answers)
                  }
                  onApprovePlan={approvePlan}
                  onSend={sendPrompt}
                  onQueue={queueMessage}
                  onSendNow={sendNow}
                  onSendQueued={pushQueued}
                  onRemoveQueued={removeQueued}
                  onMoveQueued={moveQueued}
                  onResumeQueue={resumeQueue}
                  onPlanChange={(value) => {
                    const id = activeTab?.id;
                    if (!id) return;
                    setPlanModes((previous) => ({ ...previous, [id]: value }));
                  }}
                  onCancel={stopRun}
                  onUndo={(run) => void undoRun(run)}
                  onOpenFolder={() => void openFolder()}
                  onOpenSettings={() => setShowSettings(true)}
                  onModelChange={selectProvider}
                />
              </div>
            </>
          ) : (
            <ProjectHome
              projects={projects}
              busy={busyProject}
              onAdd={() => void openFolder()}
              onOpen={(path) => void openProject(path)}
              onArchive={(path, archived) => void archiveProject(path, archived)}
              onRemove={(path) => void removeProject(path)}
            />
          )}
          {workspace && !panelOpen && (
            <button
              type="button"
              onClick={() => openPanel("overview")}
              aria-label="Open overview panel"
              title="Open overview panel"
              className="focus-ring absolute bottom-3 right-3 grid h-8 w-8 place-items-center rounded-[10px] border border-line bg-panel text-muted shadow-card transition hover:border-lineStrong hover:text-ink"
            >
              <PanelRight className="h-4 w-4" />
            </button>
          )}
        </main>

        {panelOpen && workspace && (
          <SidePanel
            tab={panelTab}
            onTab={setPanelTab}
            onClose={() => setPanelOpen(false)}
            workspace={tree ?? workspace}
            git={gitInfo}
            session={activeTab}
            lastRun={lastRun}
            editorTabs={editorTabs}
            activeEditorKey={activeEditorKey}
            editorTab={activeEditorTab}
            saving={Boolean(activeEditorTab && savingKey === activeEditorTab.key)}
            editorBusy={
              activeEditorTab?.kind === "diff" &&
              activeTab?.runningId === activeEditorTab.runId
            }
            onEditorChange={changeFile}
            onEditorSave={(tab) => void saveFile(tab)}
            onEditorClose={() => {
              if (activeEditorTab) closeEditorTab(activeEditorTab.key);
            }}
            onEditorAccept={acceptDiff}
            onEditorReject={(tab) => void rejectDiff(tab)}
            onEditorUndo={undoDiff}
            onOpenEditor={(key) => {
              setActiveEditorKey(key);
              setPanelTab("files");
            }}
            onCloseEditor={closeEditorTab}
            onOpenFile={(path) => void openFile(path)}
            onRefreshTree={() => void refreshTree()}
            browserVisible={!showSettings}
            startUrl="https://duckduckgo.com"
            wide={activeEditorTab?.kind === "diff"}
            terminalTabs={terminalTabs}
            activeTerminalId={activeTerminalId}
            terminalEntries={terminalEntries}
            terminalRunning={terminalRunning}
            onSelectTerminal={setActiveTerminalId}
            onNewTerminal={createShell}
            onCloseTerminal={closeShell}
            onClearTerminal={() => setTerminalEntries([])}
          />
        )}
      </div>

      <CommandPalette
        open={paletteOpen}
        sessions={sessions}
        openTabs={tabs}
        files={contextPaths}
        chatMeta={chatMeta}
        onClose={() => setPaletteOpen(false)}
        onOpenChat={(id) => {
          setPaletteOpen(false);
          void openSession(id);
        }}
        onOpenFile={(path) => {
          setPaletteOpen(false);
          void openFile(path);
        }}
      />

      {setupTab && (
        <AgentSetupModal
          tab={setupTab}
          onTab={setSetupTab}
          onClose={() => setSetupTab(null)}
          root={activeRoot}
          enabledSkills={chatMeta[activeTab?.id ?? ""]?.skills ?? []}
          onToggleSkill={(id, on) => {
            const chatId = activeTab?.id;
            if (!chatId) return;
            const current = chatMeta[chatId]?.skills ?? [];
            const next = on
              ? [...new Set([...current, id])]
              : current.filter((item) => item !== id);
            patchChatMeta(chatId, { skills: next });
          }}
        />
      )}

      {showSettings && settings && (
        <SettingsModal
          settings={settings}
          license={license}
          onLicenseChange={(state) => {
            setExpiryDismissed(false);
            setLicense(state);
            if (!state.active) {
              setShowSettings(false);
              setShowLicense(false);
            }
          }}
          onClose={() => setShowSettings(false)}
          onSave={updateSettings}
        />
      )}

      {showLicense && license.license && (
        <LicenseModal state={license} onClose={() => setShowLicense(false)} />
      )}

      {toast && (
        <div className="slide-up fixed bottom-4 right-4 z-[60] flex max-w-sm items-start gap-2 rounded-[10px] border border-danger/25 bg-panel px-3 py-2 text-[12px] leading-relaxed text-danger shadow-pop">
          <span className="selectable">{toast}</span>
          <button
            type="button"
            onClick={() => setToast(null)}
            className="mt-0.5 grid h-4 w-4 shrink-0 place-items-center rounded-md text-danger/60 transition hover:bg-raised hover:text-danger"
          >
            <X className="h-3 w-3" />
          </button>
        </div>
      )}
    </div>
  );
}
