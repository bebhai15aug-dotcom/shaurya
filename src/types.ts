export interface LicenseInfo {
  v: number;
  id: string;
  name: string;
  email: string;
  plan: string;
  issued: string;
  expires: string | null;
}

export interface LicenseAttempt {
  /** UTC time in RFC 3339 format. */
  at: string;
  /** "activate", "import", or "revoke". */
  action: string;
  key_hint: string;
  ok: boolean;
  reason: string | null;
}

export interface LicenseState {
  active: boolean;
  reason: string | null;
  license: LicenseInfo | null;
  key_hint: string | null;
  path: string;
  attempts: LicenseAttempt[];
}

export interface ProviderConfig {
  id: string;
  name: string;
  kind: "openai" | "anthropic";
  base_url: string;
  model: string;
  /** The short name shown in the model menu. Empty means use `model`. */
  model_name: string;
  api_key: string;
}

export interface Settings {
  primary_base_url: string;
  primary_model: string;
  primary_api_key: string;
  fallback_base_url: string;
  fallback_model: string;
  fallback_api_key: string;
  providers: ProviderConfig[];
  active_provider: string;
  temperature: number;
  /** "", "low", "medium" or "high". Sent to models that take it. */
  reasoning_effort: string;
  preferred_provider: "primary" | "fallback";
  /** A latest.json file for the update host. Empty means no update source. */
  update_url: string;
  /** Public link where new users download Shaurya. */
  download_url: string;
}

export interface SettingsView extends Settings {
  config_path: string;
}

export interface TreeNode {
  name: string;
  path: string;
  is_dir: boolean;
  children?: TreeNode[];
}

export interface WorkspaceInfo {
  path: string;
  name: string;
  tree: TreeNode[];
}

export interface Project {
  name: string;
  path: string;
  added_at: number;
  opened_at: number;
  archived: boolean;
}

export interface FilePreview {
  path: string;
  content: string;
  truncated: boolean;
}

export interface DiffInfo {
  path: string;
  diff: string;
  added: number;
  removed: number;
  before: string;
  after: string;
}

export interface UndoResult {
  restored: string[];
  errors: string[];
}

export interface WorktreeInfo {
  name: string;
  path: string;
  branch: string;
  base: string;
}

export interface GitInfo {
  is_repo: boolean;
  toplevel: string | null;
  branch: string | null;
  dirty: boolean;
}

export interface MergeResult {
  merged: boolean;
  message: string;
  branch: string;
}

export interface SessionSummary {
  id: string;
  title: string;
  updated_at: number;
  root: string;
  main_root: string;
  provider: string;
  model: string;
  tokens: number;
  runs: number;
}

export interface StoredSession {
  id: string;
  title: string;
  root: string;
  main_root: string;
  worktree: WorktreeInfo | null;
  created_at: number;
  updated_at: number;
  runs: Run[];
  provider: string;
  model: string;
  tokens: number;
}

export interface TerminalLine {
  run_id: string;
  stream: "stdout" | "stderr";
  line: string;
}

export interface TerminalEntry {
  id: string;
  text: string;
  stream: "stdout" | "stderr" | "meta";
}

export interface TerminalExit {
  run_id: string;
  code: number;
  timed_out: boolean;
  duration_ms: number;
}

export interface PtyData {
  id: string;
  data: string;
}

export interface PtyExit {
  id: string;
  code: number;
}

export type Specialist = "context" | "planner" | "editor" | "reviewer" | "subagent";

/** One question the Editor asked with the ask_user tool. */
export interface QuestionPrompt {
  question: string;
  header?: string;
  options?: string[];
  multi_select?: boolean;
}

export interface RunStats {
  prompt_tokens: number;
  completion_tokens: number;
  total_tokens: number;
  failovers: number;
  /** The model's context window, and the tokens its last step read. */
  context_tokens?: number;
  context_used?: number;
}

type AgentEventBody =
  | { type: "run_started"; run_id: string; prompt: string; mode: string }
  | {
      type: "step";
      run_id: string;
      specialist: Specialist;
      status: "started" | "finished";
      detail?: string | null;
    }
  | { type: "text_delta"; run_id: string; delta: string }
  | { type: "reasoning"; run_id: string; delta: string }
  | { type: "text_reset"; run_id: string }
  | { type: "plan"; run_id: string; plan: string }
  | { type: "exit_plan"; run_id: string; plan: string }
  | { type: "notice"; run_id: string; text: string }
  | { type: "screenshot"; run_id: string; path: string; data: string }
  | { type: "sponsored"; run_id: string; text: string }
  | { type: "question"; run_id: string; id: string; questions: QuestionPrompt[] }
  | {
      type: "tool_call";
      run_id: string;
      id: string;
      name: string;
      args: Record<string, unknown>;
    }
  | {
      type: "tool_result";
      run_id: string;
      id: string;
      name: string;
      ok: boolean;
      output: string;
    }
  | {
      type: "diff";
      run_id: string;
      turn_id: string;
      path: string;
      diff: string;
      added: number;
      removed: number;
      before: string;
      after: string;
    }
  | { type: "review"; run_id: string; verdict: string }
  | {
      type: "artifact";
      run_id: string;
      name: string;
      path: string;
      kind: string;
      preview: string;
    }
  | {
      type: "hook";
      run_id: string;
      event: string;
      output: string;
      blocked: boolean;
    }
  | { type: "provider_notice"; run_id: string; from: string; to: string; reason: string }
  | {
      type: "run_finished";
      run_id: string;
      turn_id: string;
      provider: string;
      model: string;
      summary: string;
      prompt_tokens: number;
      completion_tokens: number;
      total_tokens: number;
      failovers: number;
      context_tokens: number;
      context_used: number;
    }
  | { type: "error"; run_id: string; message: string }
  | { type: "cancelled"; run_id: string };

export type AgentEvent = AgentEventBody & { thread_id: string };

export type ChatItem =
  | { kind: "text"; id: string; content: string }
  | { kind: "reasoning"; id: string; content: string }
  | {
      kind: "step";
      id: string;
      specialist: Specialist;
      status: "started" | "finished";
      detail?: string | null;
    }
  | { kind: "plan"; id: string; plan: string }
  | { kind: "exit_plan"; id: string; plan: string; approved?: boolean }
  | { kind: "sponsored"; id: string; text: string }
  | {
      kind: "question";
      id: string;
      questions: QuestionPrompt[];
      pending: boolean;
      /** The answers picked for each question, in the same order. */
      answers?: string[][];
      skipped?: boolean;
    }
  | {
      kind: "tool";
      id: string;
      name: string;
      args: Record<string, unknown>;
      ok?: boolean;
      output?: string;
      diff?: DiffInfo;
      pending: boolean;
    }
  | { kind: "review"; id: string; text: string }
  | { kind: "recap"; id: string; text: string; removed: number }
  | {
      kind: "artifact";
      id: string;
      name: string;
      path: string;
      artifactKind: string;
      preview: string;
    }
  | { kind: "screenshot"; id: string; path: string; data: string }
  | { kind: "notice"; id: string; text: string };

export interface Run {
  id: string;
  prompt: string;
  mode?: string;
  items: ChatItem[];
  running: boolean;
  error?: string;
  cancelled?: boolean;
  turnId?: string;
  provider?: string;
  model?: string;
  stats?: RunStats;
  hasDiff?: boolean;
  undone?: boolean;
  undoMessage?: string;
}

export interface AgentTab {
  id: string;
  title: string;
  createdAt: number;
  root: string;
  mainRoot: string;
  worktree: WorktreeInfo | null;
  runs: Run[];
  runningId: string | null;
}

export interface FileTab {
  key: string;
  kind: "file";
  path: string;
  root: string;
  content: string;
  saved: string;
  truncated: boolean;
}

export interface DiffTab {
  key: string;
  kind: "diff";
  path: string;
  root: string;
  before: string;
  after: string;
  turnId: string;
  runId: string;
  accepted?: boolean;
  rejected?: boolean;
}

export type EditorTab = FileTab | DiffTab;

export interface Attachment {
  name: string;
  path: string;
  size: number;
  /// "text" or "image".
  kind: "text" | "image";
  media_type: string;
  /// The image as a data URL. Empty for text files.
  data_url: string;
  text: string;
  clipped: boolean;
}

export interface QueuedMessage {
  id: string;
  text: string;
}

export interface ShellTab {
  id: string;
  kind: "agent" | "shell";
  title: string;
  cwd: string;
}

export interface ContextPath {
  path: string;
  isDir: boolean;
}

export interface Skill {
  id: string;
  name: string;
  description: string;
  source: string;
  path: string;
  body: string;
}

export interface McpToolInfo {
  name: string;
  description: string;
  input_schema: unknown;
}

export interface McpServerInfo {
  name: string;
  command: string;
  source: string;
  tools: McpToolInfo[];
  error: string | null;
}

export interface HookView {
  before_tool: string[];
  after_tool: string[];
  turn_end: string[];
  path: string;
}

export interface UpdateInfo {
  current: string;
  version: string;
  available: boolean;
  notes: string;
}

/** A license key the owner made in Settings. */
export interface IssuedLicense {
  id: string;
  name: string;
  email: string;
  plan: string;
  issued: string;
  expires: string | null;
  key: string;
  created_at: string;
}

export interface OwnerStatus {
  key_loaded: boolean;
  issued: IssuedLicense[];
}

/** One Mac (user) as stored by the license server. */
export interface CloudDevice {
  device_id: string;
  /** "pending" | "active" | "blocked" | "expired" */
  status: string;
  plan: string;
  expires: string | null;
  license_id: string | null;
  name: string;
  email: string;
  activated_at: string | null;
  first_seen: string | null;
  last_seen: string | null;
  launches: number;
  chats: number;
  os_version: string;
  mac_model: string;
  chip: string;
  app_version: string;
}

/** This Mac's state on the license server. */
export interface CloudState {
  configured: boolean;
  online: boolean;
  device: CloudDevice | null;
  reason: string | null;
}

export interface AdminState {
  configured: boolean;
  signed_in: boolean;
  email: string;
}

export interface AdminList {
  users: CloudDevice[];
  total: number;
  pending: number;
  active: number;
}

export interface CloudEvent {
  id: number;
  device_id: string;
  kind: string;
  detail: string;
  app_version: string;
  at: string;
}
