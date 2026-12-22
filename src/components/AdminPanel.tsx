import { useCallback, useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import { invoke } from "@tauri-apps/api/core";
import { confirm, save } from "@tauri-apps/plugin-dialog";
import {
  Ban,
  Check,
  ChevronRight,
  Clock,
  Copy,
  Download,
  History,
  Loader2,
  LogOut,
  RefreshCw,
  RotateCcw,
  Search,
  ShieldCheck,
  TriangleAlert,
  Users,
  X,
} from "lucide-react";
import type { AdminList, AdminState, CloudDevice, CloudEvent } from "../types";

interface AdminPanelProps {
  admin: AdminState | null;
  onAdminChange: (state: AdminState) => void;
}

type StatusFilter = "all" | "waiting" | "active" | "blocked" | "expired" | "expiring";
type SortKey = "last_seen_desc" | "last_seen_asc" | "name_asc" | "expires_asc";

function fmtWhen(value: string | null | undefined): string {
  if (!value) return "—";
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) return value;
  return date.toLocaleString(undefined, {
    month: "short",
    day: "numeric",
    hour: "numeric",
    minute: "2-digit",
  });
}

function fmtDate(value: string | null | undefined): string {
  if (!value) return "Lifetime";
  const date = new Date(`${value}T00:00:00`);
  if (Number.isNaN(date.getTime())) return value;
  return date.toLocaleDateString(undefined, { year: "numeric", month: "short", day: "numeric" });
}

function fmtTime(value: Date): string {
  return value.toLocaleTimeString(undefined, { hour: "numeric", minute: "2-digit" });
}

function timeValue(value: string | null | undefined): number {
  if (!value) return 0;
  const time = new Date(value).getTime();
  return Number.isNaN(time) ? 0 : time;
}

function daysUntil(value: string | null | undefined): number | null {
  if (!value) return null;
  const end = new Date(`${value}T23:59:59`);
  if (Number.isNaN(end.getTime())) return null;
  return Math.ceil((end.getTime() - Date.now()) / 86400000);
}

function expiringSoon(user: CloudDevice): boolean {
  if (user.status !== "active") return false;
  const days = daysUntil(user.expires);
  return days !== null && days >= 0 && days <= 7;
}

function statusLabel(status: string): string {
  switch (status) {
    case "active":
      return "Active";
    case "pending":
      return "Waiting";
    case "blocked":
      return "On hold";
    case "expired":
      return "Expired";
    default:
      return status;
  }
}

function statusClass(status: string): string {
  switch (status) {
    case "active":
      return "bg-accent/10 text-accentSoft";
    case "pending":
      return "bg-[#FBF4E2] text-[#7A5A12]";
    case "blocked":
    case "expired":
      return "bg-danger/10 text-danger";
    default:
      return "bg-raised text-muted";
  }
}

function eventLabel(kind: string): string {
  switch (kind) {
    case "launch":
      return "Opened Shaurya";
    case "activated":
      return "License activated";
    case "blocked":
      return "Put on hold";
    case "reopened":
      return "Back to waiting";
    case "expired":
      return "License ended";
    case "chat":
      return "Used chat";
    case "project":
      return "Opened a project";
    default:
      return "Activity";
  }
}

function activateLabel(user: CloudDevice): string {
  if (user.status === "blocked") return "Reactivate";
  if (user.status === "expired") return "Renew";
  if (user.status === "active") return "Update license";
  return "Activate";
}

function Detail({ label, value, children }: { label: string; value?: string; children?: ReactNode }) {
  return (
    <div className="min-w-0">
      <dt className="text-[12px] text-faint">{label}</dt>
      <dd className="selectable mt-0.5 break-words text-[13px] text-ink">
        {children ?? (value || "—")}
      </dd>
    </div>
  );
}

export function AdminPanel({ admin, onAdminChange }: AdminPanelProps) {
  const signedIn = Boolean(admin?.signed_in);

  const [email, setEmail] = useState("");
  const [password, setPassword] = useState("");
  const [busySignIn, setBusySignIn] = useState(false);
  const [signInError, setSignInError] = useState<string | null>(null);

  const [list, setList] = useState<AdminList | null>(null);
  const [busy, setBusy] = useState<"list" | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [actionNote, setActionNote] = useState<string | null>(null);
  const [lastUpdated, setLastUpdated] = useState<Date | null>(null);
  const [actionId, setActionId] = useState<string | null>(null);
  const [copiedEmail, setCopiedEmail] = useState<string | null>(null);

  const [query, setQuery] = useState("");
  const [statusFilter, setStatusFilter] = useState<StatusFilter>("all");
  const [sortBy, setSortBy] = useState<SortKey>("last_seen_desc");

  const [selectedId, setSelectedId] = useState<string | null>(null);
  const [events, setEvents] = useState<CloudEvent[]>([]);
  const [eventsBusy, setEventsBusy] = useState(false);
  const [eventsError, setEventsError] = useState<string | null>(null);
  const [eventsVersion, setEventsVersion] = useState(0);
  const drawerCloseRef = useRef<HTMLButtonElement>(null);

  const [activateFor, setActivateFor] = useState<CloudDevice | null>(null);
  const [plan, setPlan] = useState("Personal");
  const [validity, setValidity] = useState("lifetime");
  const [customDays, setCustomDays] = useState("30");
  const [dialogError, setDialogError] = useState<string | null>(null);
  const activateButtonRef = useRef<HTMLButtonElement>(null);

  const load = useCallback(async () => {
    if (!signedIn) return;
    setBusy("list");
    setError(null);
    try {
      setList(await invoke<AdminList>("admin_list"));
      setLastUpdated(new Date());
    } catch (caught) {
      const text = String(caught);
      setError(text);
      if (text.toLowerCase().includes("sign in")) {
        try {
          onAdminChange(await invoke<AdminState>("admin_state"));
        } catch {
          onAdminChange({ configured: true, signed_in: false, email: "" });
        }
      }
    } finally {
      setBusy(null);
    }
  }, [signedIn, onAdminChange]);

  useEffect(() => {
    if (!signedIn) {
      setList(null);
      setSelectedId(null);
      setLastUpdated(null);
      return;
    }
    void load();
  }, [signedIn, load]);

  // Keep the list fresh while the panel is open.
  useEffect(() => {
    if (!signedIn) return;
    const timer = window.setInterval(() => {
      if (!busy && !actionId && !activateFor) void load();
    }, 30000);
    return () => window.clearInterval(timer);
  }, [signedIn, busy, actionId, activateFor, load]);

  const allUsers = useMemo(() => list?.users ?? [], [list]);

  const selected = useMemo(
    () => (selectedId ? allUsers.find((user) => user.device_id === selectedId) ?? null : null),
    [allUsers, selectedId],
  );

  useEffect(() => {
    if (selectedId && list && !allUsers.some((user) => user.device_id === selectedId)) {
      setSelectedId(null);
    }
  }, [allUsers, list, selectedId]);

  useEffect(() => {
    if (!selectedId) {
      setEvents([]);
      setEventsError(null);
      return;
    }
    let alive = true;
    setEventsBusy(true);
    setEventsError(null);
    setEvents([]);
    invoke<CloudEvent[]>("admin_events", { deviceId: selectedId, limit: 60 })
      .then((items) => {
        if (alive) setEvents(items);
      })
      .catch((caught) => {
        if (alive) setEventsError(String(caught));
      })
      .finally(() => {
        if (alive) setEventsBusy(false);
      });
    return () => {
      alive = false;
    };
  }, [selectedId, eventsVersion]);

  useEffect(() => {
    if (selectedId) drawerCloseRef.current?.focus();
  }, [selectedId]);

  const counts = useMemo(() => {
    let waiting = 0;
    let active = 0;
    let blocked = 0;
    let expired = 0;
    let expiring = 0;
    for (const user of allUsers) {
      if (user.status === "pending") waiting += 1;
      else if (user.status === "active") active += 1;
      else if (user.status === "blocked") blocked += 1;
      else if (user.status === "expired") expired += 1;
      if (expiringSoon(user)) expiring += 1;
    }
    return { total: allUsers.length, waiting, active, blocked, expired, expiring };
  }, [allUsers]);

  const shown = useMemo(() => {
    const needle = query.trim().toLowerCase();
    const filtered = allUsers.filter((user) => {
      if (statusFilter === "waiting" && user.status !== "pending") return false;
      if (statusFilter === "active" && user.status !== "active") return false;
      if (statusFilter === "blocked" && user.status !== "blocked") return false;
      if (statusFilter === "expired" && user.status !== "expired") return false;
      if (statusFilter === "expiring" && !expiringSoon(user)) return false;
      if (!needle) return true;
      return [
        user.name,
        user.email,
        user.plan,
        user.license_id ?? "",
        user.mac_model,
        user.chip,
        user.os_version,
        user.app_version,
        user.device_id,
      ].some((value) => value.toLowerCase().includes(needle));
    });
    const sorted = [...filtered];
    sorted.sort((a, b) => {
      switch (sortBy) {
        case "last_seen_asc":
          return timeValue(a.last_seen) - timeValue(b.last_seen);
        case "name_asc":
          return (a.name || a.email).localeCompare(b.name || b.email);
        case "expires_asc": {
          if (!a.expires && !b.expires) return 0;
          if (!a.expires) return 1;
          if (!b.expires) return -1;
          return a.expires.localeCompare(b.expires);
        }
        default:
          return timeValue(b.last_seen) - timeValue(a.last_seen);
      }
    });
    return sorted;
  }, [allUsers, query, statusFilter, sortBy]);

  const signIn = async () => {
    setSignInError(null);
    if (!email.trim() || !password) {
      setSignInError("Type your owner email and password.");
      return;
    }
    setBusySignIn(true);
    try {
      const state = await invoke<AdminState>("admin_login", {
        email: email.trim(),
        password,
      });
      setPassword("");
      onAdminChange(state);
    } catch (caught) {
      setSignInError(String(caught));
    } finally {
      setBusySignIn(false);
    }
  };

  const signOut = async () => {
    try {
      const state = await invoke<AdminState>("admin_logout");
      setList(null);
      setSelectedId(null);
      setActivateFor(null);
      setActionNote(null);
      setError(null);
      setQuery("");
      setStatusFilter("all");
      onAdminChange(state);
    } catch (caught) {
      setError(String(caught));
    }
  };

  const openActivate = (user: CloudDevice) => {
    setPlan(user.plan || "Personal");
    const remaining = daysUntil(user.expires);
    if (user.status === "active" && user.expires && remaining !== null) {
      setValidity("custom");
      setCustomDays(String(Math.max(1, remaining)));
    } else {
      setValidity("lifetime");
      setCustomDays("30");
    }
    setDialogError(null);
    setActivateFor(user);
    window.setTimeout(() => activateButtonRef.current?.focus(), 0);
  };

  const submitActivate = async () => {
    if (!activateFor) return;
    let days: number | null = null;
    if (validity !== "lifetime") {
      const value = Number(validity === "custom" ? customDays : validity);
      if (!Number.isFinite(value) || value <= 0) {
        setDialogError("Days must be 1 or more, or pick Lifetime.");
        return;
      }
      days = Math.floor(value);
    }
    setActionId(activateFor.device_id);
    setDialogError(null);
    setActionNote(null);
    try {
      const updated = await invoke<CloudDevice>("admin_activate", {
        deviceId: activateFor.device_id,
        plan: plan.trim() || "Personal",
        days,
      });
      setActivateFor(null);
      setActionNote(
        `${updated.name || updated.email} is active · ${updated.plan} · ${
          updated.expires ? `until ${fmtDate(updated.expires)}` : "Lifetime"
        }${updated.license_id ? ` · ${updated.license_id}` : ""}. The app unlocks on its next check.`,
      );
      await load();
      setEventsVersion((value) => value + 1);
    } catch (caught) {
      setDialogError(String(caught));
    } finally {
      setActionId(null);
    }
  };

  const holdUser = async (user: CloudDevice) => {
    const name = user.name || user.email || "This user";
    const sure = await confirm(
      `Put ${name} on hold? Shaurya locks on their next check, usually within a minute. You can reactivate them at any time.`,
      { title: "Put on hold", kind: "warning" },
    );
    if (!sure) return;
    setActionId(user.device_id);
    setError(null);
    setActionNote(null);
    try {
      const updated = await invoke<CloudDevice>("admin_set_status", {
        deviceId: user.device_id,
        status: "blocked",
      });
      setActionNote(`${updated.name || updated.email} is on hold. The app locks on its next check.`);
      await load();
      setEventsVersion((value) => value + 1);
    } catch (caught) {
      setError(String(caught));
    } finally {
      setActionId(null);
    }
  };

  const backToWaiting = async (user: CloudDevice) => {
    const name = user.name || user.email || "This user";
    const sure = await confirm(
      `Move ${name} back to the waiting list? Their Mac stays locked until you activate them.`,
      { title: "Back to waiting", kind: "info" },
    );
    if (!sure) return;
    setActionId(user.device_id);
    setError(null);
    setActionNote(null);
    try {
      const updated = await invoke<CloudDevice>("admin_set_status", {
        deviceId: user.device_id,
        status: "pending",
      });
      setActionNote(
        `${updated.name || updated.email} is back in the waiting list. Click Activate to turn the app on.`,
      );
      await load();
      setEventsVersion((value) => value + 1);
    } catch (caught) {
      setError(String(caught));
    } finally {
      setActionId(null);
    }
  };

  const copyEmail = async (value: string) => {
    try {
      await navigator.clipboard.writeText(value);
      setCopiedEmail(value);
      window.setTimeout(() => {
        setCopiedEmail((current) => (current === value ? null : current));
      }, 1800);
    } catch {
      setError("Could not copy the email. Select it and copy it by hand.");
    }
  };

  const exportCsv = async () => {
    if (allUsers.length === 0) return;
    setError(null);
    setActionNote(null);
    try {
      const path = await save({
        defaultPath: "shaurya-users.csv",
        filters: [{ name: "CSV file", extensions: ["csv"] }],
      });
      if (!path) return;
      await invoke("admin_export_csv", { users: allUsers, path });
      setActionNote(
        `Saved ${allUsers.length} users to ${path.split("/").pop() ?? "shaurya-users.csv"}.`,
      );
    } catch (caught) {
      setError(String(caught));
    }
  };

  const stats: { id: StatusFilter; label: string; value: number; tone: string }[] = [
    { id: "all", label: "All Macs", value: counts.total, tone: "text-ink" },
    { id: "waiting", label: "Waiting", value: counts.waiting, tone: "text-[#7A5A12]" },
    { id: "active", label: "Active", value: counts.active, tone: "text-accentSoft" },
    { id: "blocked", label: "On hold", value: counts.blocked, tone: "text-danger" },
    { id: "expired", label: "Expired", value: counts.expired, tone: "text-danger" },
    { id: "expiring", label: "Expiring soon", value: counts.expiring, tone: "text-[#7A5A12]" },
  ];

  if (!admin) {
    return (
      <div className="flex items-center gap-2 rounded-[12px] border border-line bg-surface-2 px-4 py-3 text-[13px] text-muted">
        <Loader2 className="h-3.5 w-3.5 animate-spin" />
        Checking owner sign in…
      </div>
    );
  }

  if (!admin.configured) {
    return (
      <div className="rounded-[12px] border border-line bg-surface-2 px-4 py-3 text-[13px] leading-relaxed text-muted">
        The license server is not set up in this copy of Shaurya.
      </div>
    );
  }

  if (!admin.signed_in) {
    return (
      <div className="max-w-[520px] rounded-[12px] border border-line bg-panel p-5 shadow-card">
        <div className="flex items-center gap-2">
          <ShieldCheck className="h-4 w-4 text-muted" />
          <span className="text-[14px] font-[560] text-ink">Owner sign in</span>
          <span className="ml-auto rounded-full bg-raised px-2 py-0.5 text-[12px] font-medium text-muted">
            Only for you
          </span>
        </div>
        <p className="mt-1.5 text-[13px] leading-relaxed text-muted">
          Sign in to see every Mac that runs Shaurya, activate new users, and check when they use
          the app.
        </p>
        <div className="mt-4 grid grid-cols-1 gap-3 sm:grid-cols-2">
          <label className="block min-w-0">
            <span className="mb-1 block text-[12px] font-medium text-muted">Owner email</span>
            <input
              value={email}
              onChange={(event) => {
                setEmail(event.target.value);
                if (signInError) setSignInError(null);
              }}
              placeholder="you@email.com"
              spellCheck={false}
              autoCapitalize="off"
              autoCorrect="off"
              className="focus-ring h-9 w-full rounded-lg border border-line bg-panel px-2.5 text-[13px] text-ink outline-none transition placeholder:text-placeholder focus:border-lineStrong"
            />
          </label>
          <label className="block min-w-0">
            <span className="mb-1 block text-[12px] font-medium text-muted">Password</span>
            <input
              type="password"
              value={password}
              onChange={(event) => {
                setPassword(event.target.value);
                if (signInError) setSignInError(null);
              }}
              onKeyDown={(event) => {
                if (event.key === "Enter") {
                  event.preventDefault();
                  void signIn();
                }
              }}
              placeholder="Your password"
              className="focus-ring h-9 w-full rounded-lg border border-line bg-panel px-2.5 text-[13px] text-ink outline-none transition placeholder:text-placeholder focus:border-lineStrong"
            />
          </label>
        </div>
        {signInError && (
          <div className="mt-3 flex items-start gap-2 rounded-lg border border-danger/25 bg-danger/[0.05] px-3 py-2 text-[12.5px] leading-relaxed text-danger">
            <TriangleAlert className="mt-0.5 h-3.5 w-3.5 shrink-0" />
            <span>{signInError}</span>
          </div>
        )}
        <button
          type="button"
          onClick={() => void signIn()}
          disabled={busySignIn}
          className="focus-ring mt-4 flex h-9 items-center gap-2 rounded-lg bg-accent px-4 text-[13px] font-medium text-white transition hover:bg-accentHover disabled:opacity-45"
        >
          {busySignIn ? (
            <Loader2 className="h-3.5 w-3.5 animate-spin" />
          ) : (
            <ShieldCheck className="h-3.5 w-3.5" />
          )}
          Sign in
        </button>
      </div>
    );
  }

  const working = actionId !== null;

  return (
    <div>
      <div className="flex flex-wrap items-center gap-x-3 gap-y-2">
        <span className="min-w-0 truncate text-[13px] text-muted">
          Signed in as <span className="font-medium text-ink">{admin.email}</span>
        </span>
        {lastUpdated && (
          <span className="text-[12px] text-faint">Updated {fmtTime(lastUpdated)}</span>
        )}
        <div className="ml-auto flex flex-wrap items-center gap-1.5">
          <button
            type="button"
            onClick={() => void load()}
            disabled={busy !== null || working}
            aria-label="Refresh user list"
            className="focus-ring flex h-8 items-center gap-1.5 rounded-lg border border-line bg-panel px-3 text-[12.5px] font-medium text-muted transition hover:bg-raised hover:text-ink disabled:opacity-45"
          >
            {busy === "list" ? (
              <Loader2 className="h-3.5 w-3.5 animate-spin" />
            ) : (
              <RefreshCw className="h-3.5 w-3.5" />
            )}
            Refresh
          </button>
          <button
            type="button"
            onClick={() => void exportCsv()}
            disabled={allUsers.length === 0}
            className="focus-ring flex h-8 items-center gap-1.5 rounded-lg border border-line bg-panel px-3 text-[12.5px] font-medium text-muted transition hover:bg-raised hover:text-ink disabled:opacity-45"
          >
            <Download className="h-3.5 w-3.5" />
            Export CSV
          </button>
          <button
            type="button"
            onClick={() => void signOut()}
            className="focus-ring flex h-8 items-center gap-1.5 rounded-lg border border-line bg-panel px-3 text-[12.5px] font-medium text-muted transition hover:bg-raised hover:text-ink"
          >
            <LogOut className="h-3.5 w-3.5" />
            Sign out
          </button>
        </div>
      </div>

      <div className="mt-4 grid grid-cols-2 gap-2 sm:grid-cols-3 xl:grid-cols-6">
        {stats.map((stat) => (
          <button
            key={stat.id}
            type="button"
            onClick={() => setStatusFilter(stat.id)}
            aria-pressed={statusFilter === stat.id}
            className={`focus-ring rounded-[10px] border px-3 py-2 text-left transition ${
              statusFilter === stat.id
                ? "border-accent/40 bg-accent/[0.06]"
                : "border-line bg-surface-2 hover:border-lineStrong"
            }`}
          >
            <div className="text-[12px] text-muted">{stat.label}</div>
            <div className={`mt-0.5 text-[18px] font-semibold leading-tight ${stat.tone}`}>
              {stat.value}
            </div>
          </button>
        ))}
      </div>

      <div className="mt-3 flex flex-col gap-2 rounded-[12px] border border-line bg-surface-2 p-3 sm:flex-row sm:items-center">
        <div className="relative min-w-0 flex-1">
          <Search className="pointer-events-none absolute left-2.5 top-1/2 h-3.5 w-3.5 -translate-y-1/2 text-faint" />
          <input
            value={query}
            onChange={(event) => setQuery(event.target.value)}
            placeholder="Search name, email, Mac or license ID"
            spellCheck={false}
            autoCapitalize="off"
            autoCorrect="off"
            aria-label="Search users"
            className="focus-ring h-9 w-full rounded-lg border border-line bg-panel pl-8 pr-2.5 text-[13px] text-ink outline-none transition placeholder:text-placeholder focus:border-lineStrong"
          />
        </div>
        <div className="flex flex-wrap items-center gap-2">
          <label className="flex items-center gap-1.5 text-[12px] text-muted">
            Status
            <select
              value={statusFilter}
              onChange={(event) => setStatusFilter(event.target.value as StatusFilter)}
              aria-label="Filter by status"
              className="focus-ring h-9 rounded-lg border border-line bg-panel px-2 text-[13px] text-ink outline-none transition focus:border-lineStrong"
            >
              <option value="all">All</option>
              <option value="waiting">Waiting</option>
              <option value="active">Active</option>
              <option value="blocked">On hold</option>
              <option value="expired">Expired</option>
              <option value="expiring">Expiring soon</option>
            </select>
          </label>
          <label className="flex items-center gap-1.5 text-[12px] text-muted">
            Sort
            <select
              value={sortBy}
              onChange={(event) => setSortBy(event.target.value as SortKey)}
              aria-label="Sort users"
              className="focus-ring h-9 rounded-lg border border-line bg-panel px-2 text-[13px] text-ink outline-none transition focus:border-lineStrong"
            >
              <option value="last_seen_desc">Last seen: newest</option>
              <option value="last_seen_asc">Last seen: oldest</option>
              <option value="name_asc">Name A–Z</option>
              <option value="expires_asc">Expiring first</option>
            </select>
          </label>
        </div>
      </div>

      {actionNote && (
        <div className="mt-3 flex items-start gap-2 rounded-lg border border-accent/25 bg-accent/[0.06] px-3 py-2 text-[13px] leading-relaxed text-accentSoft">
          <Check className="mt-0.5 h-3.5 w-3.5 shrink-0" />
          <span>{actionNote}</span>
        </div>
      )}
      {error && (
        <div className="mt-3 flex items-start gap-2 rounded-lg border border-danger/25 bg-danger/[0.05] px-3 py-2 text-[13px] leading-relaxed text-danger">
          <TriangleAlert className="mt-0.5 h-3.5 w-3.5 shrink-0" />
          <span>{error}</span>
        </div>
      )}

      {list === null && busy === "list" && (
        <div className="mt-4 flex items-center gap-2 text-[13px] text-muted">
          <Loader2 className="h-3.5 w-3.5 animate-spin" />
          Loading users…
        </div>
      )}

      {list !== null && shown.length === 0 && (
        <div className="mt-3 rounded-[12px] border border-line bg-surface-2 px-4 py-7 text-center">
          <Users className="mx-auto h-5 w-5 text-faint" />
          <div className="mt-2 text-[14px] font-medium text-ink">
            {allUsers.length === 0 ? "No users yet" : "No users match these filters"}
          </div>
          <p className="mx-auto mt-1 max-w-[440px] text-[12.5px] leading-relaxed text-muted">
            {allUsers.length === 0
              ? "New users show up here after they open Shaurya and send a license request."
              : "Try a different search or filter."}
          </p>
          {allUsers.length > 0 && (
            <button
              type="button"
              onClick={() => {
                setQuery("");
                setStatusFilter("all");
              }}
              className="focus-ring mt-3 h-8 rounded-lg border border-line bg-panel px-3 text-[12.5px] font-medium text-muted transition hover:bg-raised hover:text-ink"
            >
              Clear filters
            </button>
          )}
        </div>
      )}

      {list !== null && shown.length > 0 && (
        <>
          <div className="mt-3 overflow-x-auto rounded-[12px] border border-line bg-panel shadow-card">
            <div className="min-w-[660px]">
              <div className="grid grid-cols-[minmax(0,1.7fr)_104px_minmax(0,1fr)_112px_136px_24px] items-center gap-3 border-b border-line bg-surface-2 px-3.5 py-2 text-[12px] font-medium uppercase tracking-[0.05em] text-faint">
                <span>User</span>
                <span>Status</span>
                <span>Plan</span>
                <span>Expires</span>
                <span>Last seen</span>
                <span className="sr-only">Open details</span>
              </div>
              <div className="divide-y divide-line">
                {shown.map((user) => {
                  const expiring = expiringSoon(user);
                  const days = daysUntil(user.expires);
                  return (
                    <button
                      key={user.device_id}
                      type="button"
                      onClick={() => setSelectedId(user.device_id)}
                      aria-label={`Open details for ${user.name || user.email || "user"}`}
                      className={`focus-ring grid w-full grid-cols-[minmax(0,1.7fr)_104px_minmax(0,1fr)_112px_136px_24px] items-center gap-3 px-3.5 py-2.5 text-left transition hover:bg-surface-2 ${
                        selectedId === user.device_id ? "bg-accent/[0.06]" : ""
                      }`}
                    >
                      <span className="min-w-0">
                        <span className="block truncate text-[13px] font-medium text-ink">
                          {user.name || "No name"}
                        </span>
                        <span className="block truncate text-[12px] text-muted">
                          {user.email || "No email"}
                        </span>
                      </span>
                      <span>
                        <span
                          className={`inline-block rounded-full px-2 py-0.5 text-[12px] font-medium ${statusClass(user.status)}`}
                        >
                          {statusLabel(user.status)}
                        </span>
                      </span>
                      <span className="min-w-0 truncate text-[13px] text-ink">
                        {user.status === "pending" || user.status === "blocked"
                          ? "—"
                          : user.plan || "Personal"}
                      </span>
                      <span className="min-w-0">
                        <span className="block truncate text-[13px] text-ink">
                          {user.status === "pending" || user.status === "blocked"
                            ? "—"
                            : fmtDate(user.expires)}
                        </span>
                        {expiring && days !== null && (
                          <span className="block text-[12px] font-medium text-[#7A5A12]">
                            In {days === 0 ? "less than a day" : `${days} day${days === 1 ? "" : "s"}`}
                          </span>
                        )}
                      </span>
                      <span className="truncate text-[13px] text-muted">
                        {fmtWhen(user.last_seen)}
                      </span>
                      <ChevronRight className="h-4 w-4 text-faint" />
                    </button>
                  );
                })}
              </div>
            </div>
          </div>
          <p className="mt-2 text-[12px] text-faint">
            Showing {shown.length} of {counts.total} Macs. Click a row to see details and actions.
          </p>
        </>
      )}

      {selected && (
        <div className="absolute inset-0 z-30 flex justify-end">
          <button
            type="button"
            aria-label="Close user details"
            onClick={() => setSelectedId(null)}
            className="absolute inset-0 cursor-default bg-black/20"
          />
          <aside
            role="dialog"
            aria-modal="true"
            aria-label={`Details for ${selected.name || selected.email || "user"}`}
            onKeyDown={(event) => {
              if (event.key === "Escape") {
                event.preventDefault();
                event.stopPropagation();
                setSelectedId(null);
              }
            }}
            className="relative flex h-full w-[440px] max-w-full flex-col border-l border-line bg-panel shadow-pop"
          >
            <header className="flex shrink-0 items-start gap-3 border-b border-line px-5 py-4">
              <div className="grid h-10 w-10 shrink-0 place-items-center rounded-full bg-accent/10 text-[14px] font-semibold text-accentSoft">
                {(selected.name || selected.email || "S").trim().slice(0, 1).toUpperCase()}
              </div>
              <div className="min-w-0 flex-1">
                <div className="truncate text-[15px] font-[560] text-ink">
                  {selected.name || "No name"}
                </div>
                <div className="selectable truncate text-[12.5px] text-muted">
                  {selected.email || "No email"}
                </div>
              </div>
              <button
                ref={drawerCloseRef}
                type="button"
                onClick={() => setSelectedId(null)}
                aria-label="Close user details"
                title="Close"
                className="focus-ring grid h-8 w-8 shrink-0 place-items-center rounded-lg text-muted transition hover:bg-raised hover:text-ink"
              >
                <X className="h-4 w-4" />
              </button>
            </header>

            <div className="thin-scroll min-h-0 flex-1 overflow-y-auto px-5 py-4">
              <div className="flex flex-wrap items-center gap-2">
                <span
                  className={`rounded-full px-2.5 py-0.5 text-[12px] font-medium ${statusClass(selected.status)}`}
                >
                  {statusLabel(selected.status)}
                </span>
                {expiringSoon(selected) && (
                  <span className="flex items-center gap-1 rounded-full bg-[#FBF4E2] px-2.5 py-0.5 text-[12px] font-medium text-[#7A5A12]">
                    <Clock className="h-3 w-3" />
                    Expiring soon
                  </span>
                )}
                {selected.email && (
                  <button
                    type="button"
                    onClick={() => void copyEmail(selected.email)}
                    className="focus-ring ml-auto flex h-8 items-center gap-1.5 rounded-lg border border-line bg-panel px-2.5 text-[12px] font-medium text-muted transition hover:bg-raised hover:text-ink"
                  >
                    {copiedEmail === selected.email ? (
                      <Check className="h-3.5 w-3.5" />
                    ) : (
                      <Copy className="h-3.5 w-3.5" />
                    )}
                    {copiedEmail === selected.email ? "Copied" : "Copy email"}
                  </button>
                )}
              </div>

              {actionNote && (
                <div className="mt-3 flex items-start gap-2 rounded-lg border border-accent/25 bg-accent/[0.06] px-3 py-2 text-[12.5px] leading-relaxed text-accentSoft">
                  <Check className="mt-0.5 h-3.5 w-3.5 shrink-0" />
                  <span>{actionNote}</span>
                </div>
              )}
              {error && (
                <div className="mt-3 flex items-start gap-2 rounded-lg border border-danger/25 bg-danger/[0.05] px-3 py-2 text-[12.5px] leading-relaxed text-danger">
                  <TriangleAlert className="mt-0.5 h-3.5 w-3.5 shrink-0" />
                  <span>{error}</span>
                </div>
              )}

              <div className="mt-4 flex flex-wrap items-center gap-2">
                <button
                  type="button"
                  onClick={() => openActivate(selected)}
                  disabled={working}
                  className="focus-ring flex h-9 items-center gap-1.5 rounded-lg bg-accent px-3.5 text-[13px] font-medium text-white transition hover:bg-accentHover disabled:opacity-45"
                >
                  {actionId === selected.device_id ? (
                    <Loader2 className="h-3.5 w-3.5 animate-spin" />
                  ) : (
                    <Check className="h-3.5 w-3.5" />
                  )}
                  {activateLabel(selected)}
                </button>
                {selected.status !== "blocked" && (
                  <button
                    type="button"
                    onClick={() => void holdUser(selected)}
                    disabled={working}
                    className="focus-ring flex h-9 items-center gap-1.5 rounded-lg border border-danger/25 px-3 text-[13px] font-medium text-danger transition hover:bg-danger/[0.06] disabled:opacity-40"
                  >
                    <Ban className="h-3.5 w-3.5" />
                    Put on hold
                  </button>
                )}
                {selected.status === "blocked" && (
                  <button
                    type="button"
                    onClick={() => void backToWaiting(selected)}
                    disabled={working}
                    className="focus-ring flex h-9 items-center gap-1.5 rounded-lg border border-line bg-panel px-3 text-[13px] font-medium text-muted transition hover:bg-raised hover:text-ink disabled:opacity-45"
                  >
                    <RotateCcw className="h-3.5 w-3.5" />
                    Back to waiting
                  </button>
                )}
              </div>

              <dl className="mt-4 grid grid-cols-2 gap-x-4 gap-y-3">
                <Detail label="Plan" value={selected.plan || "Personal"} />
                <Detail label="License ID" value={selected.license_id || "—"} />
                <Detail label="Expires">
                  {selected.status === "pending" || selected.status === "blocked"
                    ? "—"
                    : fmtDate(selected.expires)}
                </Detail>
                <Detail label="Activated" value={fmtWhen(selected.activated_at)} />
                <Detail label="First seen" value={fmtWhen(selected.first_seen)} />
                <Detail label="Last seen" value={fmtWhen(selected.last_seen)} />
                <Detail label="Opens" value={String(selected.launches)} />
                <Detail label="Chat requests" value={String(selected.chats)} />
                <Detail
                  label="Shaurya version"
                  value={selected.app_version ? `v${selected.app_version}` : "—"}
                />
                <Detail label="Request ID" value={selected.device_id.slice(0, 8).toUpperCase()} />
                <div className="col-span-2">
                  <Detail
                    label="This Mac"
                    value={
                      [selected.mac_model, selected.chip].filter(Boolean).join(" · ") +
                        (selected.os_version ? ` · macOS ${selected.os_version}` : "") || "—"
                    }
                  />
                </div>
              </dl>

              <div className="mt-5">
                <div className="flex items-center justify-between gap-2">
                  <span className="flex items-center gap-1.5 text-[13px] font-medium text-ink">
                    <History className="h-3.5 w-3.5 text-muted" />
                    Activity
                  </span>
                  <span className="text-[12px] text-faint">
                    {eventsBusy ? "Loading…" : `${events.length} events`}
                  </span>
                </div>
                {eventsError && (
                  <div className="mt-2 rounded-lg border border-danger/25 bg-danger/[0.05] px-3 py-2 text-[12.5px] leading-relaxed text-danger">
                    {eventsError}
                  </div>
                )}
                {eventsBusy && (
                  <div className="mt-2 flex items-center gap-2 text-[12.5px] text-muted">
                    <Loader2 className="h-3.5 w-3.5 animate-spin" />
                    Loading activity…
                  </div>
                )}
                {!eventsBusy && !eventsError && events.length === 0 && (
                  <p className="mt-2 text-[12.5px] text-muted">No activity recorded yet.</p>
                )}
                {!eventsBusy && !eventsError && events.length > 0 && (
                  <ol className="mt-2 space-y-1.5">
                    {events.map((event) => (
                      <li
                        key={event.id}
                        className="flex items-start gap-2 rounded-lg border border-line bg-surface-2 px-2.5 py-2"
                      >
                        <span className="mt-1.5 h-1.5 w-1.5 shrink-0 rounded-full bg-accent/70" />
                        <div className="min-w-0 flex-1">
                          <div className="text-[12.5px] font-medium text-ink">
                            {eventLabel(event.kind)}
                          </div>
                          {event.detail && (
                            <div className="mt-0.5 break-words text-[12px] text-muted">
                              {event.detail}
                            </div>
                          )}
                        </div>
                        <span className="shrink-0 text-[12px] text-faint">
                          {fmtWhen(event.at)}
                        </span>
                      </li>
                    ))}
                  </ol>
                )}
              </div>
            </div>
          </aside>
        </div>
      )}

      {activateFor && (
        <div
          className="absolute inset-0 z-40 grid place-items-center bg-black/25 p-4"
          role="presentation"
          onClick={(event) => {
            if (event.target === event.currentTarget && actionId === null) setActivateFor(null);
          }}
        >
          <div
            role="dialog"
            aria-modal="true"
            aria-label={`${activateLabel(activateFor)} ${activateFor.name || activateFor.email || "user"}`}
            onKeyDown={(event) => {
              if (event.key === "Escape") {
                event.preventDefault();
                event.stopPropagation();
                if (actionId === null) setActivateFor(null);
              }
            }}
            className="w-full max-w-[440px] rounded-[14px] border border-line bg-panel p-5 shadow-pop"
          >
            <div className="flex items-start justify-between gap-3">
              <div className="min-w-0">
                <h3 className="text-[16px] font-[560] text-ink">
                  {activateLabel(activateFor)}: {activateFor.name || activateFor.email || "User"}
                </h3>
                <p className="mt-0.5 truncate text-[12.5px] text-muted">
                  {activateFor.email || "No email"} · {statusLabel(activateFor.status)}
                </p>
              </div>
              <button
                type="button"
                onClick={() => actionId === null && setActivateFor(null)}
                aria-label="Close activation dialog"
                className="focus-ring grid h-8 w-8 shrink-0 place-items-center rounded-lg text-muted transition hover:bg-raised hover:text-ink"
              >
                <X className="h-4 w-4" />
              </button>
            </div>
            <p className="mt-2 text-[12.5px] leading-relaxed text-muted">
              The plan and dates below belong to this user only. Their app unlocks on its next
              check, usually within a minute.
            </p>
            <div className="mt-4 grid grid-cols-1 gap-3 sm:grid-cols-2">
              <label className="block min-w-0">
                <span className="mb-1 block text-[12px] font-medium text-muted">Plan</span>
                <input
                  value={plan}
                  onChange={(event) => setPlan(event.target.value)}
                  placeholder="Personal"
                  className="focus-ring h-9 w-full rounded-lg border border-line bg-panel px-2.5 text-[13px] text-ink outline-none transition placeholder:text-placeholder focus:border-lineStrong"
                />
              </label>
              <div className="min-w-0">
                <span className="mb-1 block text-[12px] font-medium text-muted">Valid for</span>
                <div className="flex items-center gap-2">
                  <select
                    value={validity}
                    onChange={(event) => setValidity(event.target.value)}
                    aria-label="License length"
                    className="focus-ring h-9 min-w-0 flex-1 rounded-lg border border-line bg-panel px-2 text-[13px] text-ink outline-none transition focus:border-lineStrong"
                  >
                    <option value="lifetime">Lifetime</option>
                    <option value="30">30 days</option>
                    <option value="90">90 days</option>
                    <option value="365">365 days (1 year)</option>
                    <option value="custom">Custom days</option>
                  </select>
                  {validity === "custom" && (
                    <input
                      type="number"
                      min="1"
                      value={customDays}
                      onChange={(event) => setCustomDays(event.target.value)}
                      aria-label="Number of days"
                      className="focus-ring h-9 w-20 rounded-lg border border-line bg-panel px-2 text-[13px] text-ink outline-none transition focus:border-lineStrong"
                    />
                  )}
                </div>
              </div>
            </div>
            {dialogError && (
              <div className="mt-3 flex items-start gap-2 rounded-lg border border-danger/25 bg-danger/[0.05] px-3 py-2 text-[12.5px] leading-relaxed text-danger">
                <TriangleAlert className="mt-0.5 h-3.5 w-3.5 shrink-0" />
                <span>{dialogError}</span>
              </div>
            )}
            <div className="mt-4 flex items-center justify-end gap-2">
              <button
                type="button"
                onClick={() => setActivateFor(null)}
                disabled={actionId !== null}
                className="focus-ring h-9 rounded-lg px-3.5 text-[13px] text-muted transition hover:bg-raised hover:text-ink disabled:opacity-45"
              >
                Cancel
              </button>
              <button
                ref={activateButtonRef}
                type="button"
                onClick={() => void submitActivate()}
                disabled={actionId !== null}
                className="focus-ring flex h-9 items-center gap-1.5 rounded-lg bg-accent px-4 text-[13px] font-medium text-white transition hover:bg-accentHover disabled:opacity-45"
              >
                {actionId === activateFor.device_id ? (
                  <Loader2 className="h-3.5 w-3.5 animate-spin" />
                ) : (
                  <Check className="h-3.5 w-3.5" />
                )}
                {activateLabel(activateFor)}
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
