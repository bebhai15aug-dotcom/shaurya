import {
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
  type ComponentType,
} from "react";
import {
  Ban,
  Check,
  Copy,
  Cpu,
  Download,
  Eye,
  EyeOff,
  FileUp,
  Globe2,
  HardDrive,
  History,
  Keyboard,
  KeyRound,
  Loader2,
  Plus,
  Share2,
  ShieldCheck,
  SlidersHorizontal,
  Trash2,
  TriangleAlert,
  UserPlus,
  Users,
  X,
} from "lucide-react";
import { invoke } from "@tauri-apps/api/core";
import { confirm, open } from "@tauri-apps/plugin-dialog";
import { listen } from "@tauri-apps/api/event";
import type {
  AdminState,
  IssuedLicense,
  LicenseAttempt,
  LicenseState,
  OwnerStatus,
  ProviderConfig,
  Settings,
  SettingsView,
  UpdateInfo,
} from "../types";
import { PROVIDER_PRESETS, modelSeesImages, presetToProvider } from "../lib/providers";
import { expiryWarning, prettyLicenseDate } from "../lib/license";
import { ShortcutEditor } from "./ShortcutEditor";
import { AdminPanel } from "./AdminPanel";

interface SettingsModalProps {
  settings: SettingsView | null;
  license: LicenseState | null;
  onLicenseChange: (state: LicenseState) => void;
  onClose: () => void;
  onSave: (settings: Settings) => Promise<void>;
}

type PageId =
  | "providers"
  | "general"
  | "license"
  | "updates"
  | "shortcuts"
  | "owner-signin"
  | "users"
  | "share"
  | "offline"
  | "advanced";

interface NavEntry {
  id: PageId;
  label: string;
  icon: ComponentType<{ className?: string }>;
}

const PAGE_META: Record<PageId, { title: string; subtitle: string }> = {
  providers: {
    title: "Model providers",
    subtitle: "Choose the model services Shaurya can use. Changes apply after you save.",
  },
  general: {
    title: "General",
    subtitle: "Set how Shaurya writes its answers.",
  },
  license: {
    title: "License",
    subtitle: "This Mac's license and license key.",
  },
  updates: {
    title: "Updates",
    subtitle: "Check for a newer version of Shaurya.",
  },
  shortcuts: {
    title: "Keyboard shortcuts",
    subtitle: "Change the keys that open panels, chats and the terminal.",
  },
  "owner-signin": {
    title: "Owner sign in",
    subtitle: "Only for Shaurya Sharma. Sign in to see users and licenses.",
  },
  users: {
    title: "Users & licenses",
    subtitle: "See every Mac that runs Shaurya, activate users, and check activity.",
  },
  share: {
    title: "Share & invite",
    subtitle: "Send new users the download link and the first-open steps.",
  },
  offline: {
    title: "Offline keys",
    subtitle: "Make license keys that work without the internet. Keep the owner key file on this Mac.",
  },
  advanced: {
    title: "Advanced",
    subtitle: "Technical settings. Change these only if you know what they do.",
  },
};

const ACTION_LABEL: Record<string, string> = {
  activate: "Activated",
  import: "Imported",
  revoke: "Removed",
};

function attemptTime(at: string): string {
  const date = new Date(at);
  if (Number.isNaN(date.getTime())) return at;
  return date.toLocaleString(undefined, {
    year: "numeric",
    month: "short",
    day: "numeric",
    hour: "2-digit",
    minute: "2-digit",
  });
}

function emptySettings(): Settings {
  return {
    primary_base_url: "",
    primary_model: "",
    primary_api_key: "",
    fallback_base_url: "",
    fallback_model: "",
    fallback_api_key: "",
    providers: [],
    active_provider: "",
    temperature: 0.2,
    reasoning_effort: "",
    preferred_provider: "primary",
    update_url: "",
    download_url: "",
  };
}

function seedFrom(settings: SettingsView): Settings {
  const providers =
    settings.providers.length > 0
      ? settings.providers
      : PROVIDER_PRESETS.slice(0, 2).map((preset, index) => ({
          ...presetToProvider(preset),
          api_key: index === 0 ? settings.primary_api_key : settings.fallback_api_key,
        }));
  return {
    primary_base_url: settings.primary_base_url,
    primary_model: settings.primary_model,
    primary_api_key: settings.primary_api_key,
    fallback_base_url: settings.fallback_base_url,
    fallback_model: settings.fallback_model,
    fallback_api_key: settings.fallback_api_key,
    providers,
    active_provider: settings.active_provider || providers[0]?.id || "",
    temperature: settings.temperature,
    reasoning_effort: settings.reasoning_effort ?? "",
    preferred_provider: settings.preferred_provider,
    update_url: settings.update_url ?? "",
    download_url: settings.download_url ?? "",
  };
}

/// Steps for the first open on a new Mac (Gatekeeper warning in macOS 15 and later).
const installSteps = [
  "1. Open the downloaded file and drag Shaurya to Applications.",
  "2. Open Shaurya. If macOS says it cannot check the app, click Done.",
  "3. Open System Settings, go to Privacy & Security, scroll down, click Open Anyway, then click Open.",
].join("\n");

/// Ready-to-send message with the download link and the license key.
function inviteMessage(item: IssuedLicense, downloadUrl: string): string {
  const link = downloadUrl.trim();
  const firstName = item.name.trim().split(/\s+/)[0] || item.name;
  return [
    `Hi ${firstName}!`,
    "",
    "Here is your Shaurya license key:",
    item.key,
    "",
    "How to start:",
    link
      ? `1. Download Shaurya for Mac: ${link}`
      : "1. Download Shaurya for Mac: (add your download link in Share & invite first, then copy again)",
    installSteps,
    "4. Paste the key in the License key box and click Activate.",
    "",
    "Keep this key safe. It is your license.",
  ].join("\n");
}

function Field({
  label,
  value,
  onChange,
  placeholder,
  secret = false,
  visible = false,
  onToggleVisible,
}: {
  label: string;
  value: string;
  onChange: (value: string) => void;
  placeholder?: string;
  secret?: boolean;
  visible?: boolean;
  onToggleVisible?: () => void;
}) {
  return (
    <label className="block min-w-0">
      <span className="mb-1 block text-[12px] font-medium text-muted">{label}</span>
      <div className="relative">
        <input
          type={secret && !visible ? "password" : "text"}
          value={value}
          onChange={(event) => onChange(event.target.value)}
          placeholder={placeholder}
          spellCheck={false}
          autoCapitalize="off"
          autoCorrect="off"
          className={`focus-ring h-9 w-full rounded-lg border border-line bg-panel px-2.5 font-mono text-[13px] text-ink outline-none transition placeholder:text-placeholder focus:border-lineStrong ${
            secret ? "pr-9" : ""
          }`}
        />
        {secret && onToggleVisible && (
          <button
            type="button"
            onClick={onToggleVisible}
            aria-label={visible ? `Hide ${label}` : `Show ${label}`}
            title={visible ? "Hide key" : "Show key"}
            className="focus-ring absolute right-1 top-1/2 grid h-7 w-7 -translate-y-1/2 place-items-center rounded-lg text-faint transition hover:bg-raised hover:text-ink"
          >
            {visible ? <EyeOff className="h-3.5 w-3.5" /> : <Eye className="h-3.5 w-3.5" />}
          </button>
        )}
      </div>
    </label>
  );
}

function ProviderCard({
  provider,
  active,
  canDelete,
  visible,
  onActivate,
  onChange,
  onDelete,
  onToggleVisible,
}: {
  provider: ProviderConfig;
  active: boolean;
  canDelete: boolean;
  visible: boolean;
  onActivate: () => void;
  onChange: (patch: Partial<ProviderConfig>) => void;
  onDelete: () => void;
  onToggleVisible: () => void;
}) {
  const local =
    provider.base_url.includes("localhost") || provider.base_url.includes("127.0.0.1");
  const label = provider.name || "this provider";

  return (
    <div
      className={`rounded-[12px] border p-4 transition shadow-card ${
        active ? "border-accent/25 bg-accent/[0.05]" : "border-line bg-panel hover:border-lineStrong"
      }`}
    >
      <div className="flex items-center gap-2">
        <button
          type="button"
          onClick={onActivate}
          aria-label={active ? `${label} is the active provider` : `Use ${label} as the active provider`}
          aria-pressed={active}
          className={`focus-ring grid h-6 w-6 shrink-0 place-items-center rounded-full border transition ${
            active
              ? "border-accent/60 bg-accent/15 text-accent"
              : "border-lineStrong text-transparent hover:border-lineStrong"
          }`}
          title={active ? "Active provider" : "Use this provider"}
        >
          <Check className="h-3 w-3" />
        </button>
        <input
          value={provider.name}
          onChange={(event) => onChange({ name: event.target.value })}
          spellCheck={false}
          className="min-w-0 flex-1 rounded-lg bg-transparent px-1 py-0.5 text-[13px] font-medium text-ink outline-none focus:bg-surface-2"
          aria-label="Provider name"
        />
        <select
          value={provider.kind}
          onChange={(event) =>
            onChange({ kind: event.target.value as "openai" | "anthropic" })
          }
          aria-label="API protocol"
          className="focus-ring h-7 shrink-0 rounded-lg border border-line bg-panel px-1.5 text-[12px] text-muted outline-none"
          title="API protocol"
        >
          <option value="openai">OpenAI-compatible</option>
          <option value="anthropic">Anthropic</option>
        </select>
        <button
          type="button"
          onClick={onDelete}
          disabled={!canDelete}
          aria-label={`Remove ${label}`}
          title={canDelete ? "Remove provider" : "Keep at least one provider"}
          className="focus-ring grid h-7 w-7 shrink-0 place-items-center rounded-lg text-faint transition hover:bg-raised hover:text-danger disabled:opacity-30"
        >
          <Trash2 className="h-3.5 w-3.5" />
        </button>
      </div>

      <div className="mt-3">
        <Field
          label="Base URL"
          value={provider.base_url}
          onChange={(value) => onChange({ base_url: value })}
          placeholder="https://api.example.com/v1"
        />
      </div>
      <div className="mt-3 grid grid-cols-1 gap-3 sm:grid-cols-2">
        <Field
          label="Model ID"
          value={provider.model}
          onChange={(value) => onChange({ model: value })}
          placeholder="model-name"
        />
        <Field
          label="Model name"
          value={provider.model_name}
          onChange={(value) => onChange({ model_name: value })}
          placeholder={provider.model.trim() || "Shown in the app"}
        />
      </div>
      <p className="mt-1.5 text-[12px] leading-relaxed text-muted">
        The model name is the label in the model menu. Leave it empty to show the model ID.
      </p>
      {provider.model.trim() !== "" && (
        <p className="mt-1 text-[12px] leading-relaxed text-muted">
          {modelSeesImages(provider.model)
            ? "This model can look at images: attached pictures and screenshots reach it."
            : "Text-only model: it cannot look at screenshots. For design work, use a vision model (Claude, Gemini, GPT-4o…)."}
        </p>
      )}
      <div className="mt-3">
        <Field
          label="API key"
          value={provider.api_key}
          onChange={(value) => onChange({ api_key: value })}
          placeholder={local ? "Not needed for a local model" : "sk-…"}
          secret
          visible={visible}
          onToggleVisible={onToggleVisible}
        />
      </div>
      {provider.base_url.includes("freepi.ai") && (
        <p className="mt-2 rounded-lg border border-line bg-surface-2 px-3 py-2 text-[12px] leading-relaxed text-muted">
          Free PI AI is ad-supported. It adds a “Sponsored” line to some replies; Shaurya takes
          that line out of the message and shows it in its own banner.
        </p>
      )}
    </div>
  );
}

export function SettingsModal({
  settings,
  license,
  onLicenseChange,
  onClose,
  onSave,
}: SettingsModalProps) {
  const [page, setPage] = useState<PageId>("providers");
  const [draft, setDraft] = useState<Settings>(emptySettings);
  const [baseline, setBaseline] = useState<Settings>(emptySettings);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [savedNote, setSavedNote] = useState(false);
  const [showAdvanced, setShowAdvanced] = useState(false);
  const [version, setVersion] = useState("");
  const [visibleKeys, setVisibleKeys] = useState<Record<string, boolean>>({});
  const [update, setUpdate] = useState<UpdateInfo | null>(null);
  const [updateBusy, setUpdateBusy] = useState(false);
  const [updateError, setUpdateError] = useState<string | null>(null);
  const [licenseKey, setLicenseKey] = useState("");
  const [licenseBusy, setLicenseBusy] = useState<"key" | "file" | "revoke" | null>(null);
  const [licenseError, setLicenseError] = useState<string | null>(null);
  const [licenseNote, setLicenseNote] = useState<string | null>(null);
  const [copied, setCopied] = useState<string | null>(null);
  const [shareNote, setShareNote] = useState<string | null>(null);
  const [ownerStatus, setOwnerStatus] = useState<OwnerStatus | null>(null);
  const [ownerBusy, setOwnerBusy] = useState<"load" | "create" | "forget" | null>(null);
  const [ownerError, setOwnerError] = useState<string | null>(null);
  const [ownerNote, setOwnerNote] = useState<string | null>(null);
  const [ownerName, setOwnerName] = useState("");
  const [ownerEmail, setOwnerEmail] = useState("");
  const [ownerPlan, setOwnerPlan] = useState("Personal");
  const [ownerValidity, setOwnerValidity] = useState("lifetime");
  const [ownerDays, setOwnerDays] = useState("30");
  const [ownerId, setOwnerId] = useState("");
  const [lastIssued, setLastIssued] = useState<IssuedLicense | null>(null);
  const [updatePercent, setUpdatePercent] = useState<number | null>(null);
  const [admin, setAdmin] = useState<AdminState | null>(null);

  const dialogRef = useRef<HTMLDivElement>(null);
  const contentRef = useRef<HTMLDivElement>(null);

  const licenseInfo = license?.license ?? null;
  const licenseWarning = expiryWarning(licenseInfo);
  const attempts: LicenseAttempt[] = license?.attempts ?? [];

  useEffect(() => {
    if (!settings) return;
    const seeded = seedFrom(settings);
    setDraft(seeded);
    setBaseline(seeded);
  }, [settings]);

  const dirty = useMemo(
    () => JSON.stringify(draft) !== JSON.stringify(baseline),
    [draft, baseline],
  );
  const dirtyRef = useRef(false);
  dirtyRef.current = dirty;

  const refreshOwner = async () => {
    try {
      setOwnerStatus(await invoke<OwnerStatus>("owner_status"));
    } catch {
      // Not inside the app (for example a browser preview).
    }
  };

  useEffect(() => {
    void refreshOwner();
    invoke<AdminState>("admin_state")
      .then(setAdmin)
      .catch(() => undefined);
    invoke<string>("app_version")
      .then(setVersion)
      .catch(() => undefined);
  }, []);

  useEffect(() => {
    if (page === "advanced" && !showAdvanced) setShowAdvanced(true);
  }, [page, showAdvanced]);

  useEffect(() => {
    if (!admin) return;
    if (!admin.signed_in && (page === "users" || page === "share" || page === "offline")) {
      setPage("owner-signin");
    } else if (admin.signed_in && page === "owner-signin") {
      setPage("users");
    }
  }, [admin, page]);

  useEffect(() => {
    contentRef.current?.scrollTo({ top: 0 });
  }, [page]);

  const attemptClose = useCallback(async () => {
    if (!dirtyRef.current) {
      onClose();
      return;
    }
    const sure = await confirm("Close settings and discard your unsaved changes?", {
      title: "Unsaved changes",
      kind: "warning",
    });
    if (sure) onClose();
  }, [onClose]);

  useEffect(() => {
    const previous = document.activeElement as HTMLElement | null;
    dialogRef.current?.focus();
    return () => {
      previous?.focus?.();
    };
  }, []);

  useEffect(() => {
    const onKey = (event: KeyboardEvent) => {
      if (event.key === "Escape") {
        event.preventDefault();
        void attemptClose();
        return;
      }
      if (event.key === "Tab") {
        const dialog = dialogRef.current;
        if (!dialog) return;
        const focusables = Array.from(
          dialog.querySelectorAll<HTMLElement>(
            'a[href], button:not([disabled]), textarea:not([disabled]), input:not([disabled]), select:not([disabled]), [tabindex]:not([tabindex="-1"])',
          ),
        ).filter((element) => element.offsetParent !== null);
        if (focusables.length === 0) {
          event.preventDefault();
          dialog.focus();
          return;
        }
        const first = focusables[0];
        const last = focusables[focusables.length - 1];
        const active = document.activeElement;
        if (event.shiftKey) {
          if (active === first || active === dialog) {
            event.preventDefault();
            last.focus();
          }
        } else if (active === last) {
          event.preventDefault();
          first.focus();
        }
      }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [attemptClose]);

  const goPage = (next: PageId) => {
    setPage(next);
    setError(null);
  };

  const updateProvider = (id: string, patch: Partial<ProviderConfig>) => {
    setDraft((current) => ({
      ...current,
      providers: current.providers.map((provider) =>
        provider.id === id ? { ...provider, ...patch } : provider,
      ),
    }));
  };

  const removeProvider = (id: string) => {
    setDraft((current) => {
      if (current.providers.length <= 1) return current;
      const providers = current.providers.filter((provider) => provider.id !== id);
      return {
        ...current,
        providers,
        active_provider:
          current.active_provider === id ? providers[0]?.id ?? "" : current.active_provider,
      };
    });
  };

  const addPreset = (presetId: string) => {
    const preset = PROVIDER_PRESETS.find((item) => item.id === presetId);
    if (!preset) return;
    setDraft((current) => {
      if (current.providers.some((provider) => provider.id === preset.id)) {
        return { ...current, active_provider: preset.id };
      }
      return {
        ...current,
        providers: [...current.providers, presetToProvider(preset)],
        active_provider: preset.id,
      };
    });
  };

  const addCustom = () => {
    const id = `custom-${Date.now().toString(36)}`;
    setDraft((current) => ({
      ...current,
      providers: [
        ...current.providers,
        {
          id,
          name: "Custom provider",
          kind: "openai",
          base_url: "",
          model: "",
          model_name: "",
          api_key: "",
        },
      ],
      active_provider: id,
    }));
  };

  const importLicenseKey = async () => {
    const text = licenseKey.trim();
    setLicenseNote(null);
    if (!text) {
      setLicenseError("Paste a license key first.");
      return;
    }
    setLicenseBusy("key");
    setLicenseError(null);
    try {
      const state = await invoke<LicenseState>("activate_license", { key: text });
      onLicenseChange(state);
      setLicenseKey("");
      setLicenseNote(
        state.license ? `License imported for ${state.license.name}.` : "License imported.",
      );
    } catch (caught) {
      setLicenseError(String(caught));
    } finally {
      setLicenseBusy(null);
    }
  };

  const importLicenseFile = async () => {
    setLicenseNote(null);
    setLicenseError(null);
    try {
      const picked = await open({
        multiple: false,
        directory: false,
        filters: [{ name: "License key", extensions: ["key", "txt", "lic"] }],
      });
      if (!picked || Array.isArray(picked)) return;
      setLicenseBusy("file");
      const state = await invoke<LicenseState>("activate_license_file", { path: picked });
      onLicenseChange(state);
      setLicenseKey("");
      const file = picked.split("/").pop() ?? picked;
      setLicenseNote(
        state.license
          ? `License imported from ${file} for ${state.license.name}.`
          : `License imported from ${file}.`,
      );
    } catch (caught) {
      setLicenseError(String(caught));
    } finally {
      setLicenseBusy(null);
    }
  };

  const revokeLicense = async () => {
    setLicenseNote(null);
    setLicenseError(null);
    const sure = await confirm(
      "Remove the license from this Mac? Shaurya will ask for a license key again. Other Macs are not changed because checking is offline.",
      { title: "Remove license", kind: "warning" },
    );
    if (!sure) return;
    setLicenseBusy("revoke");
    try {
      const state = await invoke<LicenseState>("revoke_license");
      onLicenseChange(state);
    } catch (caught) {
      setLicenseError(String(caught));
    } finally {
      setLicenseBusy(null);
    }
  };

  const copyText = async (text: string, tag: string) => {
    try {
      await navigator.clipboard.writeText(text);
      setCopied(tag);
      setShareNote(null);
      window.setTimeout(() => {
        setCopied((current) => (current === tag ? null : current));
      }, 1800);
    } catch {
      setShareNote("Could not copy. Select the text and copy it by hand.");
    }
  };

  const loadOwnerKey = async () => {
    setOwnerError(null);
    setOwnerNote(null);
    try {
      const picked = await open({
        multiple: false,
        directory: false,
        filters: [{ name: "Owner key", extensions: ["pem", "key", "txt"] }],
      });
      if (!picked || Array.isArray(picked)) return;
      setOwnerBusy("load");
      setOwnerStatus(await invoke<OwnerStatus>("owner_load_key_file", { path: picked }));
      setOwnerNote("Owner key loaded on this Mac.");
    } catch (caught) {
      setOwnerError(String(caught));
    } finally {
      setOwnerBusy(null);
    }
  };

  const forgetOwnerKey = async () => {
    setOwnerError(null);
    setOwnerNote(null);
    const sure = await confirm(
      "Remove the owner key from this Mac? You cannot make new offline license keys until you load it again.",
      { title: "Remove owner key", kind: "warning" },
    );
    if (!sure) return;
    setOwnerBusy("forget");
    try {
      setOwnerStatus(await invoke<OwnerStatus>("owner_remove_key"));
      setLastIssued(null);
      setOwnerNote("Owner key removed from this Mac.");
    } catch (caught) {
      setOwnerError(String(caught));
    } finally {
      setOwnerBusy(null);
    }
  };

  const createOwnerKey = async () => {
    setOwnerError(null);
    setOwnerNote(null);
    if (!ownerName.trim()) {
      setOwnerError("Add the client's name.");
      return;
    }
    const days =
      ownerValidity === "lifetime"
        ? null
        : Number(ownerValidity === "custom" ? ownerDays : ownerValidity);
    if (days !== null && (!Number.isFinite(days) || days <= 0)) {
      setOwnerError("Days must be 1 or more, or pick Lifetime.");
      return;
    }
    setOwnerBusy("create");
    try {
      const made = await invoke<IssuedLicense>("owner_issue_license", {
        name: ownerName.trim(),
        email: ownerEmail.trim(),
        plan: ownerPlan.trim() || "Personal",
        days,
        id: ownerId.trim() || null,
      });
      setLastIssued(made);
      setOwnerName("");
      setOwnerEmail("");
      setOwnerId("");
      await refreshOwner();
    } catch (caught) {
      setOwnerError(String(caught));
    } finally {
      setOwnerBusy(null);
    }
  };

  const checkUpdate = async () => {
    setUpdateBusy(true);
    setUpdateError(null);
    setUpdate(null);
    setUpdatePercent(null);
    try {
      setUpdate(await invoke<UpdateInfo>("check_for_update"));
    } catch (caught) {
      setUpdateError(String(caught));
    } finally {
      setUpdateBusy(false);
    }
  };

  const startUpdate = async () => {
    setUpdateBusy(true);
    setUpdateError(null);
    setUpdatePercent(null);
    const stop = await listen<{ downloaded: number; total: number | null }>(
      "update-progress",
      (event) => {
        const { downloaded, total } = event.payload;
        if (total && total > 0) {
          setUpdatePercent(Math.min(100, Math.round((downloaded / total) * 100)));
        }
      },
    );
    try {
      await invoke("install_update");
    } catch (caught) {
      setUpdateError(String(caught));
      setUpdateBusy(false);
      stop();
    }
  };

  const save = async () => {
    setError(null);
    if (draft.providers.length === 0) {
      setError("Add at least one provider.");
      return;
    }
    for (const provider of draft.providers) {
      if (!/^https?:\/\//i.test(provider.base_url.trim())) {
        setError(
          `${provider.name || "A provider"} needs a Base URL that starts with http:// or https://.`,
        );
        return;
      }
      if (!provider.model.trim()) {
        setError(`${provider.name || "A provider"} needs a model ID.`);
        return;
      }
    }
    setSaving(true);
    try {
      await onSave(draft);
      setBaseline(draft);
      setSavedNote(true);
      window.setTimeout(() => setSavedNote(false), 2500);
    } catch (caught) {
      setError(caught instanceof Error ? caught.message : String(caught));
    } finally {
      setSaving(false);
    }
  };

  const generalNav: NavEntry[] = [
    { id: "providers", label: "Model providers", icon: Cpu },
    { id: "general", label: "General", icon: SlidersHorizontal },
    { id: "license", label: "License", icon: ShieldCheck },
    { id: "updates", label: "Updates", icon: Download },
    { id: "shortcuts", label: "Keyboard shortcuts", icon: Keyboard },
  ];

  const ownerNav: NavEntry[] = [
    { id: "users", label: "Users & licenses", icon: Users },
    { id: "share", label: "Share & invite", icon: Share2 },
    { id: "offline", label: "Offline keys", icon: UserPlus },
  ];

  const advancedNav: NavEntry[] = [
    { id: "advanced", label: "Advanced settings", icon: SlidersHorizontal },
  ];
  const generalEntries = showAdvanced ? [...generalNav, ...advancedNav] : generalNav;

  const renderNav = (entries: NavEntry[]) =>
    entries.map((entry) => {
      const Icon = entry.icon;
      const active = page === entry.id;
      return (
        <button
          key={entry.id}
          type="button"
          onClick={() => goPage(entry.id)}
          aria-current={active ? "page" : undefined}
          className={`focus-ring flex h-9 w-full items-center gap-2.5 rounded-[8px] px-2.5 text-left text-[13px] transition ${
            active ? "bg-selected font-medium text-ink" : "text-muted hover:bg-raised hover:text-ink"
          }`}
        >
          <Icon className="h-4 w-4 shrink-0" />
          <span className="truncate">{entry.label}</span>
        </button>
      );
    });

  const renderProviders = () => (
    <section aria-label="Model providers">
      <div className="mb-3 flex items-center gap-2">
        <h2 className="text-[14px] font-[560] text-ink">Providers</h2>
        <span className="text-[12px] text-faint">{draft.providers.length} configured</span>
      </div>
      <div className="space-y-3">
        {draft.providers.map((provider) => (
          <ProviderCard
            key={provider.id}
            provider={provider}
            active={provider.id === draft.active_provider}
            canDelete={draft.providers.length > 1}
            visible={Boolean(visibleKeys[provider.id])}
            onActivate={() =>
              setDraft((current) => ({
                ...current,
                active_provider: provider.id,
              }))
            }
            onChange={(patch) => updateProvider(provider.id, patch)}
            onDelete={() => removeProvider(provider.id)}
            onToggleVisible={() =>
              setVisibleKeys((current) => ({
                ...current,
                [provider.id]: !current[provider.id],
              }))
            }
          />
        ))}
      </div>

      <div className="mt-8">
        <div className="mb-3 flex items-center gap-2">
          <Plus className="h-4 w-4 text-muted" />
          <h2 className="text-[14px] font-[560] text-ink">Add a provider</h2>
        </div>
        <div className="grid grid-cols-2 gap-2.5 sm:grid-cols-4">
          {PROVIDER_PRESETS.map((preset) => {
            const added = draft.providers.some((provider) => provider.id === preset.id);
            return (
              <button
                key={preset.id}
                type="button"
                onClick={() => addPreset(preset.id)}
                aria-pressed={added}
                className={`focus-ring flex min-h-[58px] items-start gap-2 rounded-[10px] border px-3 py-2.5 text-left transition ${
                  added
                    ? "border-accent/25 bg-accent/[0.05]"
                    : "border-line bg-panel hover:border-lineStrong hover:bg-surface-2"
                }`}
              >
                {preset.id === "ollama" ? (
                  <HardDrive className="mt-0.5 h-4 w-4 shrink-0 text-muted" />
                ) : (
                  <Globe2 className="mt-0.5 h-4 w-4 shrink-0 text-muted" />
                )}
                <span className="min-w-0">
                  <span className="flex items-center gap-1 text-[12.5px] font-medium text-ink">
                    <span className="truncate">{preset.name}</span>
                    {added && <Check className="h-3 w-3 shrink-0 text-accent" />}
                  </span>
                  <span className="mt-0.5 block text-[12px] leading-snug text-muted">
                    {preset.note}
                  </span>
                </span>
              </button>
            );
          })}
          <button
            type="button"
            onClick={addCustom}
            className="focus-ring flex min-h-[58px] items-start gap-2 rounded-[10px] border border-dashed border-lineStrong px-3 py-2.5 text-left transition hover:border-lineStrong hover:bg-surface-2"
          >
            <KeyRound className="mt-0.5 h-4 w-4 shrink-0 text-muted" />
            <span>
              <span className="block text-[12.5px] font-medium text-ink">Custom</span>
              <span className="mt-0.5 block text-[12px] leading-snug text-muted">
                Any OpenAI-compatible API
              </span>
            </span>
          </button>
        </div>
      </div>
    </section>
  );

  const renderGeneral = () => (
    <section aria-label="General">
      <div className="rounded-[12px] border border-line bg-panel p-4 shadow-card">
        <div className="flex items-center gap-3">
          <label htmlFor="setting-temperature" className="text-[13px] font-medium text-ink">
            Temperature
          </label>
          <input
            id="setting-temperature"
            type="range"
            min="0"
            max="1.2"
            step="0.1"
            value={draft.temperature}
            onChange={(event) =>
              setDraft((current) => ({
                ...current,
                temperature: Number(event.target.value),
              }))
            }
            className="h-1 flex-1 cursor-pointer"
            style={{ accentColor: "#6da34d" }}
          />
          <span className="w-9 text-right font-mono text-[12px] text-ink">
            {draft.temperature.toFixed(1)}
          </span>
        </div>
        <p className="mt-2 text-[12px] leading-relaxed text-muted">
          Lower is more precise. Higher is more creative. 0.2 is a good default for code.
        </p>
      </div>

      <div className="mt-3 rounded-[12px] border border-line bg-panel p-4 shadow-card">
        <div className="flex items-center gap-3">
          <label htmlFor="setting-reasoning-effort" className="text-[13px] font-medium text-ink">
            Reasoning effort
          </label>
          <select
            id="setting-reasoning-effort"
            value={draft.reasoning_effort}
            onChange={(event) =>
              setDraft((current) => ({
                ...current,
                reasoning_effort: event.target.value,
              }))
            }
            className="focus-ring ml-auto h-8 rounded-lg border border-line bg-panel px-2 text-[12.5px] text-ink"
          >
            <option value="">Auto</option>
            <option value="low">Low</option>
            <option value="medium">Medium</option>
            <option value="high">High</option>
          </select>
        </div>
        <p className="mt-2 text-[12px] leading-relaxed text-muted">
          How long a reasoning model may think. Sent to OpenAI o-series and GPT-5 models, and to
          OpenRouter. Other models ignore it.
        </p>
      </div>

      <div className="mt-3 flex flex-wrap items-center justify-between gap-3 rounded-[12px] border border-line bg-surface-2 px-4 py-3">
        <div className="min-w-0">
          <div className="text-[13px] font-medium text-ink">Advanced settings</div>
          <p className="mt-0.5 text-[12px] leading-relaxed text-muted">
            Update link and config file. Change these only if you know what they do.
          </p>
        </div>
        <button
          type="button"
          onClick={() => {
            setShowAdvanced(true);
            goPage("advanced");
          }}
          className="focus-ring h-9 shrink-0 rounded-lg border border-line bg-panel px-3 text-[13px] font-medium text-muted transition hover:bg-raised hover:text-ink"
        >
          {showAdvanced ? "Open advanced settings" : "Show advanced settings"}
        </button>
      </div>
    </section>
  );

  const renderLicense = () => (
    <section aria-label="License">
      {licenseInfo ? (
        <div className="rounded-[12px] border border-line bg-panel p-4 shadow-card">
          <div className="flex items-start justify-between gap-4">
            <div className="min-w-0">
              <div className="truncate text-[14px] font-medium text-ink">{licenseInfo.name}</div>
              <div className="truncate text-[13px] text-muted">
                {licenseInfo.email || "No email on file"}
              </div>
            </div>
            <span className="shrink-0 rounded-full bg-accent/10 px-2.5 py-0.5 text-[12px] font-medium text-accentSoft">
              {licenseInfo.plan || "Personal"}
            </span>
          </div>
          <div className="mt-4 grid grid-cols-2 gap-x-6 gap-y-3 sm:grid-cols-4">
            <div>
              <div className="text-[12px] text-faint">License ID</div>
              <div className="selectable mt-0.5 truncate font-mono text-[12.5px] text-ink">
                {licenseInfo.id}
              </div>
            </div>
            <div>
              <div className="text-[12px] text-faint">Issued</div>
              <div className="mt-0.5 text-[13px] text-ink">
                {prettyLicenseDate(licenseInfo.issued)}
              </div>
            </div>
            <div>
              <div className="text-[12px] text-faint">Expires</div>
              <div className="mt-0.5 text-[13px] text-ink">
                {prettyLicenseDate(licenseInfo.expires)}
              </div>
            </div>
            <div>
              <div className="text-[12px] text-faint">License key</div>
              <div className="selectable mt-0.5 truncate font-mono text-[12.5px] text-ink">
                {license?.key_hint ?? "—"}
              </div>
            </div>
          </div>
        </div>
      ) : (
        <div className="rounded-[12px] border border-line bg-surface-2 px-4 py-3 text-[13px] leading-relaxed text-muted">
          {license?.reason ?? "No license is activated on this Mac."}
        </div>
      )}

      {licenseWarning && (
        <div className="mt-3 flex items-start gap-2 rounded-[12px] border border-[#E7D4A6] bg-[#FBF4E2] px-3.5 py-2.5 text-[13px] leading-relaxed text-[#7A5A12]">
          <TriangleAlert className="mt-0.5 h-3.5 w-3.5 shrink-0" />
          <span>{licenseWarning.detail}</span>
        </div>
      )}

      <div className="mt-4 rounded-[12px] border border-line bg-panel p-4 shadow-card">
        <h2 className="text-[14px] font-[560] text-ink">Import a license</h2>
        <p className="mt-1 text-[12.5px] leading-relaxed text-muted">
          Paste a new key or open a key file. The key is checked and saved on this Mac.
        </p>
        <textarea
          value={licenseKey}
          onChange={(event) => {
            setLicenseKey(event.target.value);
            if (licenseError) setLicenseError(null);
            if (licenseNote) setLicenseNote(null);
          }}
          placeholder="SHRY1.…"
          spellCheck={false}
          autoCapitalize="off"
          autoCorrect="off"
          rows={2}
          aria-label="License key"
          className="focus-ring mt-3 w-full resize-y rounded-lg border border-line bg-surface-2 p-2.5 font-mono text-[12.5px] leading-relaxed text-ink outline-none transition placeholder:text-placeholder focus:border-lineStrong"
        />
        <div className="mt-3 flex flex-wrap items-center gap-2">
          <button
            type="button"
            onClick={() => void importLicenseKey()}
            disabled={licenseBusy !== null || licenseKey.trim().length === 0}
            className="focus-ring flex h-9 items-center gap-1.5 rounded-lg bg-accent px-3.5 text-[13px] font-medium text-white transition hover:bg-accentHover disabled:opacity-45"
          >
            {licenseBusy === "key" ? (
              <Loader2 className="h-3.5 w-3.5 animate-spin" />
            ) : (
              <KeyRound className="h-3.5 w-3.5" />
            )}
            Import key
          </button>
          <button
            type="button"
            onClick={() => void importLicenseFile()}
            disabled={licenseBusy !== null}
            className="focus-ring flex h-9 items-center gap-1.5 rounded-lg border border-line bg-panel px-3 text-[13px] font-medium text-muted transition hover:bg-raised hover:text-ink disabled:opacity-45"
          >
            {licenseBusy === "file" ? (
              <Loader2 className="h-3.5 w-3.5 animate-spin" />
            ) : (
              <FileUp className="h-3.5 w-3.5" />
            )}
            Import from file
          </button>
        </div>
        {licenseError && (
          <div className="mt-3 flex items-start gap-2 rounded-lg border border-danger/25 bg-danger/[0.05] px-3 py-2 text-[12.5px] leading-relaxed text-danger">
            <TriangleAlert className="mt-0.5 h-3.5 w-3.5 shrink-0" />
            <span>{licenseError}</span>
          </div>
        )}
        {licenseNote && (
          <div className="mt-3 flex items-start gap-2 rounded-lg border border-accent/25 bg-accent/[0.06] px-3 py-2 text-[12.5px] leading-relaxed text-accentSoft">
            <Check className="mt-0.5 h-3.5 w-3.5 shrink-0" />
            <span>{licenseNote}</span>
          </div>
        )}
      </div>

      <div className="mt-4 rounded-[12px] border border-line bg-panel p-4 shadow-card">
        <h2 className="text-[14px] font-[560] text-ink">Remove the license from this Mac</h2>
        <p className="mt-1 text-[12.5px] leading-relaxed text-muted">
          This takes the license off this Mac only. It does not cancel your license or change other
          Macs. Shaurya will ask for a license key again.
        </p>
        <button
          type="button"
          onClick={() => void revokeLicense()}
          disabled={licenseBusy !== null || !license?.active}
          className="focus-ring mt-3 flex h-9 items-center gap-1.5 rounded-lg border border-danger/25 px-3.5 text-[13px] font-medium text-danger transition hover:bg-danger/[0.06] disabled:opacity-40"
        >
          {licenseBusy === "revoke" ? (
            <Loader2 className="h-3.5 w-3.5 animate-spin" />
          ) : (
            <Ban className="h-3.5 w-3.5" />
          )}
          Remove license
        </button>
      </div>
    </section>
  );

  const installedVersion = update?.current || version;

  const renderUpdates = () => (
    <section aria-label="Updates">
      <div className="rounded-[12px] border border-line bg-panel p-5 shadow-card">
        <div className="flex flex-wrap items-start gap-3">
          <div className="min-w-0 flex-1">
            <div className="text-[14px] font-medium text-ink">
              Shaurya{installedVersion ? ` v${installedVersion}` : ""}
            </div>
            <p className="mt-1 text-[12.5px] leading-relaxed text-muted">
              Shaurya checks for updates every time it starts. If a newer version is ready, a
              banner offers a one-click update.
            </p>
          </div>
          <div className="flex flex-wrap items-center gap-2">
            <button
              type="button"
              onClick={() => void checkUpdate()}
              disabled={updateBusy}
              className="focus-ring flex h-9 items-center gap-1.5 rounded-lg border border-line bg-panel px-3.5 text-[13px] font-medium text-muted transition hover:bg-raised hover:text-ink disabled:opacity-45"
            >
              {updateBusy && updatePercent === null ? (
                <Loader2 className="h-3.5 w-3.5 animate-spin" />
              ) : (
                <Download className="h-3.5 w-3.5" />
              )}
              {updateBusy && updatePercent === null ? "Checking…" : "Check for updates"}
            </button>
            {update?.available && (
              <button
                type="button"
                onClick={() => void startUpdate()}
                disabled={updateBusy}
                className="focus-ring flex h-9 items-center gap-1.5 rounded-lg bg-accent px-4 text-[13px] font-medium text-white transition hover:bg-accentHover disabled:opacity-45"
              >
                {updateBusy && <Loader2 className="h-3.5 w-3.5 animate-spin" />}
                {updateBusy
                  ? updatePercent !== null
                    ? `Updating ${updatePercent}%`
                    : "Updating…"
                  : "Update now"}
              </button>
            )}
          </div>
        </div>

        {update && !update.available && !updateBusy && (
          <div className="mt-4 flex items-center gap-2 rounded-lg border border-accent/25 bg-accent/[0.06] px-3 py-2.5 text-[13px] text-accentSoft">
            <Check className="h-4 w-4 shrink-0" />
            You have the newest version.
          </div>
        )}
        {update?.available && (
          <div className="mt-4 rounded-lg border border-accent/25 bg-accent/[0.06] px-3 py-2.5">
            <div className="text-[13px] font-medium text-accentSoft">
              Version {update.version} is ready.
            </div>
            {update.notes && (
              <p className="mt-1 whitespace-pre-line text-[12.5px] leading-relaxed text-muted">
                {update.notes}
              </p>
            )}
          </div>
        )}
        {updateError && (
          <div className="mt-3 flex items-start gap-2 rounded-lg border border-danger/25 bg-danger/[0.05] px-3 py-2 text-[12.5px] leading-relaxed text-danger">
            <TriangleAlert className="mt-0.5 h-3.5 w-3.5 shrink-0" />
            <span>{updateError}</span>
          </div>
        )}
      </div>
    </section>
  );

  const renderShare = () => (
    <section aria-label="Share and invite">
      <div className="rounded-[12px] border border-line bg-panel p-4 shadow-card">
        <div className="flex items-center gap-1.5">
          <Share2 className="h-4 w-4 text-muted" />
          <h2 className="text-[14px] font-[560] text-ink">Download link</h2>
        </div>
        <p className="mt-1 text-[12.5px] leading-relaxed text-muted">
          This is the link new users open to download Shaurya. It is also used in the invite
          message. Click Save changes after you edit it.
        </p>
        <div className="mt-3 flex flex-wrap items-center gap-2">
          <input
            value={draft.download_url}
            onChange={(event) =>
              setDraft((current) => ({ ...current, download_url: event.target.value }))
            }
            placeholder="https://…/Shaurya.dmg"
            spellCheck={false}
            autoCapitalize="off"
            autoCorrect="off"
            aria-label="Download link"
            className="focus-ring h-9 min-w-0 flex-1 rounded-lg border border-line bg-panel px-2.5 font-mono text-[12.5px] text-ink outline-none transition placeholder:text-placeholder focus:border-lineStrong"
          />
          <button
            type="button"
            onClick={() => void copyText(draft.download_url.trim(), "link")}
            disabled={!draft.download_url.trim()}
            className="focus-ring flex h-9 items-center gap-1.5 rounded-lg border border-line bg-panel px-3 text-[13px] font-medium text-muted transition hover:bg-raised hover:text-ink disabled:opacity-45"
          >
            {copied === "link" ? <Check className="h-3.5 w-3.5" /> : <Copy className="h-3.5 w-3.5" />}
            {copied === "link" ? "Copied" : "Copy link"}
          </button>
        </div>
        {shareNote && (
          <div className="mt-2 text-[12px] leading-relaxed text-danger">{shareNote}</div>
        )}
      </div>

      <div className="mt-4 rounded-[12px] border border-line bg-panel p-4 shadow-card">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <h2 className="text-[14px] font-[560] text-ink">First open on a new Mac</h2>
          <button
            type="button"
            onClick={() => void copyText(installSteps, "steps")}
            className="focus-ring flex h-8 items-center gap-1.5 rounded-lg border border-line bg-panel px-3 text-[12.5px] font-medium text-muted transition hover:bg-raised hover:text-ink"
          >
            {copied === "steps" ? <Check className="h-3.5 w-3.5" /> : <Copy className="h-3.5 w-3.5" />}
            {copied === "steps" ? "Copied" : "Copy steps"}
          </button>
        </div>
        <p className="mt-1.5 text-[12.5px] leading-relaxed text-muted">
          New Macs show a warning until Apple checks the app. Send these steps with the link:
        </p>
        <ol className="mt-2 list-decimal space-y-1 rounded-lg border border-line bg-surface-2 py-2.5 pl-8 pr-3 text-[12.5px] leading-relaxed text-ink">
          <li>Open the downloaded file and drag Shaurya to Applications.</li>
          <li>Open Shaurya. If macOS says it cannot check the app, click Done.</li>
          <li>
            Open System Settings, go to Privacy &amp; Security, scroll down, click Open Anyway, then
            click Open.
          </li>
        </ol>
      </div>

      <div className="mt-4 rounded-[12px] border border-line bg-surface-2 px-4 py-3 text-[12.5px] leading-relaxed text-muted">
        When you make an offline key in <span className="font-medium text-ink">Offline keys</span>,
        click <span className="font-medium text-ink">Copy message</span> to get the key, the
        download link and these steps in one ready-to-send message.
      </div>
    </section>
  );

  const renderOffline = () => (
    <section aria-label="Offline keys">
      <div className="rounded-[12px] border border-line bg-panel p-4 shadow-card">
        <div className="flex flex-wrap items-center gap-1.5">
          <KeyRound className="h-4 w-4 text-muted" />
          <h2 className="text-[14px] font-[560] text-ink">Offline license keys</h2>
          {ownerStatus?.key_loaded && (
            <span className="ml-auto rounded-full bg-accent/10 px-2.5 py-0.5 text-[12px] font-medium text-accentSoft">
              Owner key loaded
            </span>
          )}
        </div>

        {!ownerStatus?.key_loaded ? (
          <>
            <p className="mt-1.5 text-[12.5px] leading-relaxed text-muted">
              Load your owner key file to make license keys for new users. The key file is private.
              It stays on this Mac and is never inside the app.
            </p>
            <button
              type="button"
              onClick={() => void loadOwnerKey()}
              disabled={ownerBusy !== null}
              className="focus-ring mt-3 flex h-9 items-center gap-1.5 rounded-lg border border-line bg-panel px-3.5 text-[13px] font-medium text-muted transition hover:bg-raised hover:text-ink disabled:opacity-45"
            >
              {ownerBusy === "load" ? (
                <Loader2 className="h-3.5 w-3.5 animate-spin" />
              ) : (
                <FileUp className="h-3.5 w-3.5" />
              )}
              Load owner key file
            </button>
          </>
        ) : (
          <>
            <p className="mt-1.5 text-[12.5px] leading-relaxed text-muted">
              Keys you make here work without the internet. Fill in the client details, then pick
              how long the license works.
            </p>
            <div className="mt-3 grid grid-cols-1 gap-3 sm:grid-cols-2">
              <label className="block min-w-0">
                <span className="mb-1 block text-[12px] font-medium text-muted">Client name</span>
                <input
                  value={ownerName}
                  onChange={(event) => {
                    setOwnerName(event.target.value);
                    if (ownerError) setOwnerError(null);
                  }}
                  placeholder="Aarav Sharma"
                  className="focus-ring h-9 w-full rounded-lg border border-line bg-panel px-2.5 text-[13px] text-ink outline-none transition placeholder:text-placeholder focus:border-lineStrong"
                />
              </label>
              <label className="block min-w-0">
                <span className="mb-1 block text-[12px] font-medium text-muted">
                  Email (optional)
                </span>
                <input
                  value={ownerEmail}
                  onChange={(event) => setOwnerEmail(event.target.value)}
                  placeholder="client@email.com"
                  spellCheck={false}
                  autoCapitalize="off"
                  autoCorrect="off"
                  className="focus-ring h-9 w-full rounded-lg border border-line bg-panel px-2.5 text-[13px] text-ink outline-none transition placeholder:text-placeholder focus:border-lineStrong"
                />
              </label>
              <label className="block min-w-0">
                <span className="mb-1 block text-[12px] font-medium text-muted">Plan</span>
                <input
                  value={ownerPlan}
                  onChange={(event) => setOwnerPlan(event.target.value)}
                  placeholder="Personal"
                  className="focus-ring h-9 w-full rounded-lg border border-line bg-panel px-2.5 text-[13px] text-ink outline-none transition placeholder:text-placeholder focus:border-lineStrong"
                />
              </label>
              <div className="min-w-0">
                <span className="mb-1 block text-[12px] font-medium text-muted">Valid for</span>
                <div className="flex items-center gap-2">
                  <select
                    value={ownerValidity}
                    onChange={(event) => setOwnerValidity(event.target.value)}
                    aria-label="Offline license length"
                    className="focus-ring h-9 min-w-0 flex-1 rounded-lg border border-line bg-panel px-2 text-[13px] text-ink outline-none transition focus:border-lineStrong"
                  >
                    <option value="lifetime">Lifetime</option>
                    <option value="30">30 days</option>
                    <option value="90">90 days</option>
                    <option value="365">365 days (1 year)</option>
                    <option value="custom">Custom days</option>
                  </select>
                  {ownerValidity === "custom" && (
                    <input
                      type="number"
                      min="1"
                      value={ownerDays}
                      onChange={(event) => setOwnerDays(event.target.value)}
                      aria-label="Number of days"
                      className="focus-ring h-9 w-20 rounded-lg border border-line bg-panel px-2 text-[13px] text-ink outline-none transition focus:border-lineStrong"
                    />
                  )}
                </div>
              </div>
              <label className="block min-w-0 sm:col-span-2">
                <span className="mb-1 block text-[12px] font-medium text-muted">
                  License ID (optional)
                </span>
                <input
                  value={ownerId}
                  onChange={(event) => setOwnerId(event.target.value)}
                  placeholder="Leave empty to make one, for example SHRY-4F2A-9C10"
                  spellCheck={false}
                  autoCapitalize="off"
                  autoCorrect="off"
                  className="focus-ring h-9 w-full rounded-lg border border-line bg-panel px-2.5 font-mono text-[13px] text-ink outline-none transition placeholder:text-placeholder focus:border-lineStrong"
                />
              </label>
            </div>
            <div className="mt-3 flex flex-wrap items-center gap-2">
              <button
                type="button"
                onClick={() => void createOwnerKey()}
                disabled={ownerBusy !== null || ownerName.trim().length === 0}
                className="focus-ring flex h-9 items-center gap-1.5 rounded-lg bg-accent px-3.5 text-[13px] font-medium text-white transition hover:bg-accentHover disabled:opacity-45"
              >
                {ownerBusy === "create" ? (
                  <Loader2 className="h-3.5 w-3.5 animate-spin" />
                ) : (
                  <KeyRound className="h-3.5 w-3.5" />
                )}
                Create license key
              </button>
              <button
                type="button"
                onClick={() => void forgetOwnerKey()}
                disabled={ownerBusy !== null}
                className="focus-ring ml-auto flex h-9 items-center gap-1.5 rounded-lg border border-line bg-panel px-3 text-[13px] font-medium text-muted transition hover:bg-raised hover:text-ink disabled:opacity-45"
              >
                Forget owner key
              </button>
            </div>
          </>
        )}

        {ownerError && (
          <div className="mt-3 flex items-start gap-2 rounded-lg border border-danger/25 bg-danger/[0.05] px-3 py-2 text-[12.5px] leading-relaxed text-danger">
            <TriangleAlert className="mt-0.5 h-3.5 w-3.5 shrink-0" />
            <span>{ownerError}</span>
          </div>
        )}
        {ownerNote && (
          <div className="mt-3 flex items-start gap-2 rounded-lg border border-accent/25 bg-accent/[0.06] px-3 py-2 text-[12.5px] leading-relaxed text-accentSoft">
            <Check className="mt-0.5 h-3.5 w-3.5 shrink-0" />
            <span>{ownerNote}</span>
          </div>
        )}

        {lastIssued && (
          <div className="mt-4 rounded-[10px] border border-accent/25 bg-accent/[0.04] p-3.5">
            <div className="flex flex-wrap items-center gap-2">
              <span className="text-[13px] font-medium text-ink">
                Key made for {lastIssued.name}
              </span>
              <span className="font-mono text-[12px] text-faint">{lastIssued.id}</span>
            </div>
            <textarea
              readOnly
              value={lastIssued.key}
              rows={3}
              aria-label="New license key"
              className="selectable mt-2.5 w-full resize-none rounded-lg border border-line bg-panel p-2.5 font-mono text-[12px] leading-relaxed text-ink outline-none"
            />
            <div className="mt-2.5 flex flex-wrap items-center gap-2">
              <button
                type="button"
                onClick={() => void copyText(lastIssued.key, "new-key")}
                className="focus-ring flex h-8 items-center gap-1.5 rounded-lg bg-accent px-3 text-[12.5px] font-medium text-white transition hover:bg-accentHover"
              >
                {copied === "new-key" ? (
                  <Check className="h-3.5 w-3.5" />
                ) : (
                  <Copy className="h-3.5 w-3.5" />
                )}
                {copied === "new-key" ? "Copied" : "Copy key"}
              </button>
              <button
                type="button"
                onClick={() =>
                  void copyText(inviteMessage(lastIssued, draft.download_url), "new-invite")
                }
                className="focus-ring flex h-8 items-center gap-1.5 rounded-lg border border-line bg-panel px-3 text-[12.5px] font-medium text-muted transition hover:bg-raised hover:text-ink"
              >
                {copied === "new-invite" ? (
                  <Check className="h-3.5 w-3.5" />
                ) : (
                  <Share2 className="h-3.5 w-3.5" />
                )}
                {copied === "new-invite" ? "Copied" : "Copy message with link"}
              </button>
              <button
                type="button"
                onClick={() => void copyText(lastIssued.id, "new-id")}
                className="focus-ring flex h-8 items-center gap-1.5 rounded-lg border border-line bg-panel px-3 text-[12.5px] font-medium text-muted transition hover:bg-raised hover:text-ink"
              >
                {copied === "new-id" ? <Check className="h-3.5 w-3.5" /> : <Copy className="h-3.5 w-3.5" />}
                {copied === "new-id" ? "Copied" : "Copy ID"}
              </button>
            </div>
          </div>
        )}

        {(ownerStatus?.issued.length ?? 0) > 0 && (
          <div className="mt-4">
            <div className="flex items-center gap-1.5">
              <span className="text-[13px] font-medium text-ink">Keys you made</span>
              <span className="text-[12px] text-faint">{ownerStatus?.issued.length}</span>
            </div>
            <div className="thin-scroll mt-2 max-h-[240px] space-y-1.5 overflow-y-auto pr-1">
              {ownerStatus?.issued.map((item) => (
                <div
                  key={`${item.key}`}
                  className="flex flex-wrap items-center gap-x-2 gap-y-1 rounded-lg border border-line bg-surface-2 px-3 py-2"
                >
                  <div className="min-w-0 flex-1">
                    <div className="flex flex-wrap items-center gap-x-2">
                      <span className="truncate text-[13px] font-medium text-ink">{item.name}</span>
                      <span className="font-mono text-[12px] text-faint">{item.id}</span>
                    </div>
                    <div className="truncate text-[12px] text-muted" title={item.email || undefined}>
                      {item.plan || "Personal"} ·{" "}
                      {item.expires ? `Until ${prettyLicenseDate(item.expires)}` : "Lifetime"}
                      {item.email ? ` · ${item.email}` : ""}
                    </div>
                  </div>
                  <button
                    type="button"
                    onClick={() => void copyText(item.key, `key-${item.key}`)}
                    className="focus-ring flex h-8 items-center gap-1 rounded-lg border border-line bg-panel px-2.5 text-[12px] font-medium text-muted transition hover:bg-raised hover:text-ink"
                  >
                    {copied === `key-${item.key}` ? (
                      <Check className="h-3.5 w-3.5" />
                    ) : (
                      <Copy className="h-3.5 w-3.5" />
                    )}
                    {copied === `key-${item.key}` ? "Copied" : "Copy key"}
                  </button>
                  <button
                    type="button"
                    onClick={() =>
                      void copyText(inviteMessage(item, draft.download_url), `invite-${item.key}`)
                    }
                    className="focus-ring flex h-8 items-center gap-1 rounded-lg border border-line bg-panel px-2.5 text-[12px] font-medium text-muted transition hover:bg-raised hover:text-ink"
                  >
                    {copied === `invite-${item.key}` ? (
                      <Check className="h-3.5 w-3.5" />
                    ) : (
                      <Share2 className="h-3.5 w-3.5" />
                    )}
                    {copied === `invite-${item.key}` ? "Copied" : "Copy message"}
                  </button>
                </div>
              ))}
            </div>
          </div>
        )}
      </div>

      <div className="mt-4 rounded-[12px] border border-line bg-panel p-4 shadow-card">
        <div className="flex items-center gap-1.5">
          <History className="h-4 w-4 text-muted" />
          <h2 className="text-[14px] font-[560] text-ink">Activation attempts</h2>
          <span className="text-[12px] text-faint">{attempts.length}</span>
        </div>
        {attempts.length === 0 ? (
          <p className="mt-2 text-[12.5px] text-muted">No activation attempts yet.</p>
        ) : (
          <div className="thin-scroll mt-3 max-h-[240px] space-y-1.5 overflow-y-auto pr-1">
            {attempts.map((attempt, index) => (
              <div
                key={`${attempt.at}-${index}`}
                className="flex items-start gap-2 rounded-lg border border-line bg-surface-2 px-3 py-2"
              >
                <span
                  className={`mt-1.5 h-2 w-2 shrink-0 rounded-full ${
                    attempt.ok ? "bg-accent" : "bg-danger"
                  }`}
                />
                <div className="min-w-0 flex-1">
                  <div className="flex flex-wrap items-center gap-x-2 gap-y-0.5">
                    <span className="text-[12.5px] font-medium text-ink">
                      {ACTION_LABEL[attempt.action] ?? attempt.action}{" "}
                      {attempt.ok ? "OK" : "Failed"}
                    </span>
                    <span className="selectable font-mono text-[12px] text-faint">
                      {attempt.key_hint}
                    </span>
                    <span className="ml-auto shrink-0 text-[12px] text-faint">
                      {attemptTime(attempt.at)}
                    </span>
                  </div>
                  {attempt.reason && (
                    <div className="mt-0.5 text-[12px] leading-relaxed text-danger">
                      {attempt.reason}
                    </div>
                  )}
                </div>
              </div>
            ))}
          </div>
        )}
      </div>
    </section>
  );

  const renderAdvanced = () => (
    <section aria-label="Advanced settings">
      <div className="rounded-[12px] border border-line bg-panel p-4 shadow-card">
        <Field
          label="Update link"
          value={draft.update_url}
          onChange={(value) => setDraft((current) => ({ ...current, update_url: value }))}
          placeholder="https://…/latest.json"
        />
        <p className="mt-2 text-[12px] leading-relaxed text-muted">
          This link points to the latest.json file of your release. Shaurya checks it for updates.
          Save changes first, then open Updates and click Check for updates.
        </p>
      </div>
      <div className="mt-3 rounded-[12px] border border-line bg-panel p-4 shadow-card">
        <h2 className="text-[14px] font-[560] text-ink">Config file</h2>
        <p className="mt-1 text-[12px] leading-relaxed text-muted">
          Shaurya saves your settings in this file.
        </p>
        <div className="mt-2 flex flex-wrap items-center gap-2">
          <code className="selectable min-w-0 flex-1 truncate rounded-lg border border-line bg-surface-2 px-2.5 py-2 font-mono text-[12px] text-muted">
            {settings?.config_path ?? ""}
          </code>
          <button
            type="button"
            onClick={() => void copyText(settings?.config_path ?? "", "config-path")}
            disabled={!settings?.config_path}
            className="focus-ring flex h-8 items-center gap-1.5 rounded-lg border border-line bg-panel px-3 text-[12.5px] font-medium text-muted transition hover:bg-raised hover:text-ink disabled:opacity-45"
          >
            {copied === "config-path" ? <Check className="h-3.5 w-3.5" /> : <Copy className="h-3.5 w-3.5" />}
            {copied === "config-path" ? "Copied" : "Copy path"}
          </button>
        </div>
      </div>
      <div className="mt-4 flex justify-end">
        <button
          type="button"
          onClick={() => {
            setShowAdvanced(false);
            goPage("general");
          }}
          className="focus-ring h-9 rounded-lg border border-line bg-panel px-3.5 text-[13px] font-medium text-muted transition hover:bg-raised hover:text-ink"
        >
          Hide advanced settings
        </button>
      </div>
    </section>
  );

  const meta = PAGE_META[page];
  const editablePage =
    page === "providers" || page === "general" || page === "share" || page === "advanced";
  const footerStatus = dirty
    ? "You have unsaved changes."
    : savedNote
      ? "Saved."
      : editablePage
        ? "Changes apply after you save."
        : "Buttons on this page apply right away.";

  return (
    <div
      ref={dialogRef}
      role="dialog"
      aria-modal="true"
      aria-labelledby="settings-title"
      tabIndex={-1}
      className="slide-up fixed bottom-2 left-[52px] right-2 top-11 z-40 flex overflow-hidden rounded-[14px] border border-line bg-workspace shadow-pop outline-none"
    >
      <aside className="flex w-[236px] shrink-0 flex-col border-r border-line bg-workspace px-3 py-4">
        <div className="px-2">
          <h2 id="settings-title" className="text-[20px] font-[560] tracking-[-0.012em] text-ink">
            Settings
          </h2>
          <p className="mt-0.5 text-[13px] text-muted">Shaurya on this Mac</p>
        </div>
        <nav aria-label="Settings pages" className="thin-scroll mt-4 min-h-0 flex-1 overflow-y-auto">
          <div className="px-2 pb-1 text-[12px] font-medium uppercase tracking-[0.06em] text-faint">
            General
          </div>
          <div className="flex flex-col gap-0.5">{renderNav(generalEntries)}</div>

          {admin?.signed_in ? (
            <>
              <div className="mt-5 px-2 pb-1 text-[12px] font-medium uppercase tracking-[0.06em] text-faint">
                Owner
              </div>
              <div className="flex flex-col gap-0.5">{renderNav(ownerNav)}</div>
            </>
          ) : admin ? (
            <>
              <div className="mt-5 px-2 pb-1 text-[12px] font-medium uppercase tracking-[0.06em] text-faint">
                Owner
              </div>
              <div className="flex flex-col gap-0.5">
                {renderNav([{ id: "owner-signin", label: "Owner sign in", icon: ShieldCheck }])}
              </div>
            </>
          ) : null}

        </nav>
        <div className="mt-3 shrink-0 px-2 pt-2 text-[12px] text-faint">
          {version ? `Version ${version}` : ""}
        </div>
      </aside>

      <div className="flex min-w-0 flex-1 flex-col bg-panel">
        <div ref={contentRef} className="thin-scroll min-h-0 flex-1 overflow-y-auto px-8 py-6">
          <div className="mx-auto max-w-[980px]">
            <div className="mb-5 flex items-start justify-between gap-4">
              <div>
                <h1 className="text-[24px] font-[560] tracking-[-0.02em] text-ink">{meta.title}</h1>
                <p className="mt-1 text-[13px] leading-relaxed text-muted">{meta.subtitle}</p>
              </div>
              <button
                type="button"
                onClick={() => void attemptClose()}
                aria-label="Close settings"
                title="Close settings"
                className="focus-ring grid h-8 w-8 shrink-0 place-items-center rounded-lg text-muted transition hover:bg-raised hover:text-ink"
              >
                <X className="h-4 w-4" />
              </button>
            </div>

            {page === "providers" && renderProviders()}
            {page === "general" && renderGeneral()}
            {page === "license" && renderLicense()}
            {page === "updates" && renderUpdates()}
            {page === "shortcuts" && <ShortcutEditor />}
            {(page === "owner-signin" || page === "users") && (
              <AdminPanel admin={admin} onAdminChange={setAdmin} />
            )}
            {page === "share" && renderShare()}
            {page === "offline" && renderOffline()}
            {page === "advanced" && renderAdvanced()}
          </div>
        </div>

        {error && (
          <div className="mx-8 mb-2 flex items-start gap-2 rounded-lg border border-danger/25 bg-danger/[0.05] px-3 py-2 text-[12.5px] leading-relaxed text-danger">
            <TriangleAlert className="mt-0.5 h-3.5 w-3.5 shrink-0" />
            <span>{error}</span>
          </div>
        )}

        <footer className="flex shrink-0 items-center gap-3 border-t border-line px-8 py-3.5">
          <div
            className={`min-w-0 flex-1 text-[12.5px] ${
              dirty ? "font-medium text-[#7A5A12]" : "text-muted"
            }`}
            aria-live="polite"
          >
            {footerStatus}
          </div>
          <button
            type="button"
            onClick={() => void attemptClose()}
            className="focus-ring h-9 rounded-lg px-3.5 text-[13px] text-muted transition hover:bg-raised hover:text-ink"
          >
            Close
          </button>
          <button
            type="button"
            onClick={() => void save()}
            disabled={saving || !dirty}
            className="focus-ring flex h-9 min-w-[124px] items-center justify-center gap-1.5 rounded-lg bg-accent px-4 text-[13px] font-medium text-white transition hover:bg-accentHover disabled:opacity-45"
          >
            {saving && <Loader2 className="h-3.5 w-3.5 animate-spin" />}
            {saving ? "Saving…" : "Save changes"}
          </button>
        </footer>
      </div>
    </div>
  );
}
