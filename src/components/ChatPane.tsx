import { useEffect, useRef, useState } from "react";
import {
  ArrowUp,
  AtSign,
  Check,
  ChevronDown,
  ChevronRight,
  ChevronUp,
  Command,
  Eye,
  FileCode2,
  FileText,
  FolderOpen,
  Hand,
  ListChecks,
  Plus,
  Loader2,
  MessageSquare,
  Pause,
  ScrollText,
  Send,
  Settings2,
  Sparkles,
  Target,
  Terminal,
  Undo2,
  X,
} from "lucide-react";
import type {
  Attachment,
  ChatItem,
  ContextPath,
  DiffInfo,
  QueuedMessage,
  Run,
  SettingsView,
  WorkspaceInfo,
} from "../types";
import { TOOL_LABEL, contextFill, formatTokens, toolTarget } from "../lib/format";
import { activeProvider, modelLabel, modelSeesImages, providerReady } from "../lib/providers";
import { SLASH_COMMANDS, findSlashCommand } from "../lib/slash";
import { DiffBlock } from "./DiffBlock";
import { WinterScene } from "./Sidebar";
import { Markdown } from "./Markdown";
import { Logo } from "./Brand";

interface ChatPaneProps {
  runs: Run[];
  runningId: string | null;
  workspace: WorkspaceInfo | null;
  hasKey: boolean;
  settings: SettingsView | null;
  contextPaths: ContextPath[];
  queue: QueuedMessage[];
  queuePaused: boolean;
  plan: boolean;
  attachments: Attachment[];
  goal: string | null;
  onClearGoal: () => void;
  onAttach: () => void;
  onRemoveAttachment: (path: string) => void;
  onOpenDiff: (diff: DiffInfo, runId: string) => void;
  onOpenArtifact: (path: string) => void;
  onAnswerQuestion: (
    runId: string,
    item: Extract<ChatItem, { kind: "question" }>,
    answers: string[][],
  ) => void;
  onApprovePlan: (runId: string, itemId: string) => void;
  onSend: (prompt: string) => Promise<void>;
  onQueue: (prompt: string) => void;
  onSendNow: (prompt: string) => void;
  onSendQueued: (id: string) => void;
  onRemoveQueued: (id: string) => void;
  onMoveQueued: (id: string, direction: -1 | 1) => void;
  onResumeQueue: () => void;
  onPlanChange: (value: boolean) => void;
  onCancel: () => void;
  onUndo: (run: Run) => void;
  onOpenFolder: () => void;
  onOpenSettings: () => void;
  onModelChange: (providerId: string) => Promise<void>;
}

interface Suggestion {
  key: string;
  label: string;
  hint: string;
  insert: string;
}



function formatSize(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${Math.round(bytes / 1024)} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
}

function formatArgument(value: unknown): string {
  if (typeof value === "string") {
    return value.length > 900 ? `${value.slice(0, 900)}…` : value;
  }
  if (typeof value === "number" || typeof value === "boolean") return String(value);
  if (value === null || value === undefined) return "—";
  const text = JSON.stringify(value);
  return text.length > 900 ? `${text.slice(0, 900)}…` : text;
}

function ToolArguments({ args }: { args: Record<string, unknown> }) {
  const entries = Object.entries(args).filter(([key]) => key !== "__raw");
  if (entries.length === 0) return null;
  return (
    <div className="space-y-1">
      {entries.map(([key, value]) => (
        <div key={key} className="grid grid-cols-[82px_minmax(0,1fr)] gap-2 text-[11px] leading-relaxed">
          <span className="truncate text-faint">{key.replace(/_/g, " ")}</span>
          <span className="selectable break-words font-mono text-[11px] text-muted">
            {formatArgument(value)}
          </span>
        </div>
      ))}
    </div>
  );
}

function ToolItemView({
  item,
  runId,
  onOpenDiff,
}: {
  item: Extract<ChatItem, { kind: "tool" }>;
  runId: string;
  onOpenDiff: (diff: DiffInfo, runId: string) => void;
}) {
  const [open, setOpen] = useState(false);
  const target = toolTarget(item.name, item.args);
  const label = TOOL_LABEL[item.name] ?? item.name;
  const failed = item.ok === false;

  return (
    <div className="py-0.5">
      <button
        type="button"
        onClick={() => setOpen((value) => !value)}
        className="group flex h-7 w-full items-center gap-1.5 rounded-full px-1.5 text-left transition hover:bg-white/50"
      >
        <span
          className={`grid h-4 w-4 shrink-0 place-items-center ${
            item.pending ? "text-accent" : failed ? "text-danger" : "text-muted/70"
          }`}
        >
          {item.pending ? (
            <Loader2 className="h-3 w-3 animate-spin" />
          ) : failed ? (
            <X className="h-3 w-3" />
          ) : (
            <Check className="h-3 w-3" />
          )}
        </span>
        <span className="shrink-0 text-[12px] text-muted">
          {item.pending ? "Running" : label}
        </span>
        {target && (
          <span className="min-w-0 truncate font-mono text-[11.5px] text-muted/80">
            {target}
          </span>
        )}
        {item.pending && <span className="shrink-0 text-[12px] text-muted">…</span>}
        <ChevronRight
          className={`ml-auto h-3 w-3 shrink-0 text-faint/70 opacity-0 transition group-hover:opacity-100 ${
            open ? "rotate-90" : ""
          }`}
        />
      </button>

      {item.diff && (
        <div className="px-1 pb-1.5">
          <DiffBlock
            diff={item.diff}
            compact
            onOpen={() => item.diff && onOpenDiff(item.diff, runId)}
          />
        </div>
      )}

      {open && (
        <div className="mt-1 space-y-3 rounded-[14px] border border-line/70 bg-white/70 px-3 py-2.5 backdrop-blur-sm">
          <ToolArguments args={item.args} />
          {item.output && (
            <div>
              <div className="mb-1 text-[11px] font-medium uppercase tracking-[0.1em] text-faint">
                Result
              </div>
              <pre className="selectable max-h-56 overflow-auto whitespace-pre-wrap rounded-[10px] bg-white/80 p-2 font-mono text-[11px] leading-relaxed text-muted">
                {item.output.length > 4000 ? `${item.output.slice(0, 4000)}…` : item.output}
              </pre>
            </div>
          )}
        </div>
      )}
    </div>
  );
}

function QuestionCard({
  item,
  onAnswer,
}: {
  item: Extract<ChatItem, { kind: "question" }>;
  onAnswer: (answers: string[][]) => void;
}) {
  const [picked, setPicked] = useState<string[][]>(() => item.questions.map(() => []));
  const [custom, setCustom] = useState<string[]>(() => item.questions.map(() => ""));
  const done = !item.pending;

  const toggle = (questionIndex: number, option: string, multiple: boolean) => {
    if (done) return;
    setPicked((previous) =>
      previous.map((list, index) => {
        if (index !== questionIndex) return list;
        if (multiple) {
          return list.includes(option)
            ? list.filter((value) => value !== option)
            : [...list, option];
        }
        return list.includes(option) ? [] : [option];
      }),
    );
  };

  const submit = () => {
    if (done) return;
    onAnswer(
      item.questions.map((_, index) => {
        const list = [...(picked[index] ?? [])];
        const text = (custom[index] ?? "").trim();
        if (text) list.push(text);
        return list;
      }),
    );
  };

  return (
    <div className="rounded-[10px] border border-accent/25 bg-accent/[0.04] px-3.5 py-3">
      <div className="mb-2 flex items-center gap-1.5 text-[11px] font-semibold uppercase tracking-[0.1em] text-faint">
        <MessageSquare className="h-3 w-3 text-accent/70" />
        Question
      </div>
      <div className="space-y-3">
        {item.questions.map((question, index) => (
          <div key={index}>
            <div className="text-[12.5px] font-medium leading-relaxed text-ink">
              {question.header ? (
                <span className="mr-1.5 text-faint">{question.header}</span>
              ) : null}
              {question.question}
            </div>
            {done ? (
              <div className="mt-1 text-[12px] text-muted">
                {item.skipped
                  ? "Skipped."
                  : item.answers?.[index]?.length
                    ? item.answers[index].join(", ")
                    : "No answer."}
              </div>
            ) : (
              <>
                {(question.options ?? []).length > 0 && (
                  <div className="mt-1.5 flex flex-wrap gap-1.5">
                    {(question.options ?? []).map((option) => {
                      const active = (picked[index] ?? []).includes(option);
                      const recommended = option.toLowerCase().includes("(recommended)");
                      const label = recommended
                        ? option.replace(/\s*\(recommended\)\s*/i, "").trim() || option
                        : option;
                      return (
                        <button
                          key={option}
                          type="button"
                          onClick={() => toggle(index, option, Boolean(question.multi_select))}
                          className={`focus-ring flex items-center gap-1.5 rounded-lg border px-2.5 py-1 text-[12px] transition ${
                            active
                              ? "border-accent/40 bg-accent/10 text-ink"
                              : "border-line text-muted hover:border-lineStrong hover:text-ink"
                          }`}
                        >
                          {label}
                          {recommended && (
                            <span className="rounded-full bg-accent/15 px-1.5 text-[10px] font-medium text-accentSoft">
                              Recommended
                            </span>
                          )}
                        </button>
                      );
                    })}
                  </div>
                )}
                <input
                  value={custom[index] ?? ""}
                  onChange={(event) =>
                    setCustom((previous) =>
                      previous.map((value, at) => (at === index ? event.target.value : value)),
                    )
                  }
                  placeholder="Or type your answer…"
                  className="mt-1.5 w-full rounded-lg border border-line bg-surface px-2.5 py-1.5 text-[12px] text-ink outline-none placeholder:text-faint focus:border-lineStrong"
                />
              </>
            )}
          </div>
        ))}
      </div>
      {!done && (
        <div className="mt-2.5 flex items-center gap-2">
          <button
            type="button"
            onClick={submit}
            className="focus-ring rounded-lg bg-accent px-2.5 py-1 text-[12px] font-medium text-white transition hover:bg-accentHover"
          >
            Send answer
          </button>
          <button
            type="button"
            onClick={() => onAnswer(item.questions.map(() => []))}
            className="focus-ring rounded-lg border border-line px-2.5 py-1 text-[12px] text-muted transition hover:border-lineStrong hover:text-ink"
          >
            Skip
          </button>
        </div>
      )}
    </div>
  );
}

function ItemView({
  item,
  runId,
  liveText,
  onOpenDiff,
  onOpenArtifact,
  onAnswerQuestion,
  onApprovePlan,
}: {
  item: ChatItem;
  runId: string;
  liveText?: boolean;
  onOpenDiff: (diff: DiffInfo, runId: string) => void;
  onOpenArtifact: (path: string) => void;
  onAnswerQuestion: (
    runId: string,
    item: Extract<ChatItem, { kind: "question" }>,
    answers: string[][],
  ) => void;
  onApprovePlan: (runId: string, itemId: string) => void;
}) {
  switch (item.kind) {
    case "step":
      // The pipeline steps (Context Finder, Planner, Editor, Reviewer) are
      // internal; FreeMilk shows one stream, not a step for each.
      return null;
    case "text":
      if (!item.content.trim()) return null;
      return (
        <div
          className={`selectable py-0.5 text-[13.5px] leading-[1.72] ${
            liveText ? "fm-stream" : ""
          }`}
        >
          <Markdown text={item.content} />
        </div>
      );
    case "reasoning":
      if (!item.content.trim()) return null;
      return (
        <details className="group rounded-[10px] border border-line bg-panel/70 px-3 py-2">
          <summary className="flex cursor-pointer list-none items-center gap-1.5 text-[11px] font-medium text-faint">
            <ChevronRight className="h-3 w-3 transition group-open:rotate-90" />
            Thinking
          </summary>
          <div className="selectable mt-2 max-h-64 overflow-auto whitespace-pre-wrap text-[12px] leading-relaxed text-faint">
            {item.content}
          </div>
        </details>
      );
    case "plan":
      return (
        <div className="rounded-[10px] border border-line bg-panel px-3.5 py-3">
          <div className="mb-2 flex items-center gap-1.5 text-[11px] font-semibold uppercase tracking-[0.1em] text-faint">
            <ListChecks className="h-3 w-3 text-accent/70" />
            Plan
          </div>
          <div className="selectable text-[12px] leading-relaxed text-muted">
            <Markdown text={item.plan} />
          </div>
        </div>
      );
    case "exit_plan":
      return (
        <div className="rounded-[10px] border border-accent/25 bg-accent/[0.04] px-3.5 py-3">
          <div className="mb-2 flex items-center gap-1.5 text-[11px] font-semibold uppercase tracking-[0.1em] text-faint">
            <ListChecks className="h-3 w-3 text-accent/70" />
            Plan for approval
          </div>
          <div className="selectable text-[12px] leading-relaxed text-muted">
            <Markdown text={item.plan} />
          </div>
          <div className="mt-3 flex items-center gap-2">
            {item.approved ? (
              <span className="rounded-lg border border-accent/30 bg-accent/10 px-2.5 py-1 text-[12px] font-medium text-accentSoft">
                Approved — starting the build
              </span>
            ) : (
              <button
                type="button"
                onClick={() => onApprovePlan(runId, item.id)}
                className="focus-ring rounded-lg bg-accent px-2.5 py-1 text-[12px] font-medium text-white transition hover:bg-accentHover"
              >
                Approve &amp; build
              </button>
            )}
          </div>
        </div>
      );
    case "artifact":
      return (
        <div className="overflow-hidden rounded-[10px] border border-line bg-panel">
          <div className="flex h-8 items-center gap-2 px-2.5">
            <FileText className="h-3.5 w-3.5 shrink-0 text-accent/75" />
            <span className="min-w-0 truncate text-[12px] text-ink/90">{item.name}</span>
            <span className="shrink-0 rounded-full border border-line px-1.5 text-[10px] text-faint">
              {item.artifactKind}
            </span>
            <button
              type="button"
              onClick={() => onOpenArtifact(item.path)}
              className="focus-ring ml-auto shrink-0 rounded-lg border border-line px-2 py-0.5 text-[11px] text-muted transition hover:border-lineStrong hover:text-ink"
            >
              Open
            </button>
          </div>
          <div className="selectable max-h-56 overflow-auto border-t border-line px-3 py-2 text-[12px] leading-relaxed text-muted">
            {item.artifactKind === "markdown" ? (
              <Markdown text={item.preview} />
            ) : (
              <pre className="whitespace-pre-wrap font-mono text-[11px] text-faint">
                {item.preview}
              </pre>
            )}
          </div>
          <div className="truncate border-t border-line px-3 py-1 font-mono text-[10px] text-faint">
            {item.path}
          </div>
        </div>
      );
    case "recap":
      return (
        <div className="rounded-[10px] border border-line bg-panel px-3.5 py-3">
          <div className="mb-2 flex items-center gap-1.5 text-[11px] font-semibold uppercase tracking-[0.1em] text-faint">
            <ScrollText className="h-3 w-3 text-accent/70" />
            Compacted chat
            <span className="font-normal normal-case tracking-normal text-faint/70">
              {item.removed} earlier turn{item.removed === 1 ? "" : "s"}
            </span>
          </div>
          <div className="selectable whitespace-pre-wrap text-[12px] leading-relaxed text-muted">
            {item.text}
          </div>
        </div>
      );
    case "review":
      return (
        <div className="rounded-[10px] border border-line bg-panel px-3.5 py-3">
          <div className="mb-2 flex items-center gap-1.5 text-[11px] font-semibold uppercase tracking-[0.1em] text-faint">
            <MessageSquare className="h-3 w-3" />
            Review
          </div>
          <div className="selectable text-[12px] leading-relaxed text-muted">
            <Markdown text={item.text} />
          </div>
        </div>
      );
    case "notice":
      return (
        <div className="flex items-start gap-2 rounded-[14px] bg-white/70 px-3 py-1.5 text-[11px] leading-relaxed text-muted shadow-float backdrop-blur-sm">
          <Sparkles className="mt-0.5 h-3 w-3 shrink-0 text-accent" />
          {item.text}
        </div>
      );
    case "screenshot":
      return (
        <div className="overflow-hidden rounded-[10px] border border-line bg-panel">
          <img
            src={`data:image/png;base64,${item.data}`}
            alt={item.path}
            className="max-h-[360px] w-full bg-white object-contain"
          />
          <div className="truncate border-t border-line px-3 py-1 font-mono text-[10px] text-faint">
            {item.path}
          </div>
        </div>
      );
    case "sponsored":
      return (
        <div className="rounded-[10px] border border-line bg-panel px-3.5 py-2.5">
          <div className="mb-1 flex items-center gap-1.5 text-[10px] font-semibold uppercase tracking-[0.1em] text-faint">
            <Sparkles className="h-3 w-3 text-accent/70" />
            Sponsored
          </div>
          <div className="selectable text-[12px] leading-relaxed text-muted">
            <Markdown text={item.text} />
          </div>
        </div>
      );
    case "question":
      return (
        <QuestionCard
          item={item}
          onAnswer={(answers) => onAnswerQuestion(runId, item, answers)}
        />
      );
    case "tool":
      return <ToolItemView item={item} runId={runId} onOpenDiff={onOpenDiff} />;
    default:
      return null;
  }
}

function RunView({
  run,
  running,
  elapsed,
  onUndo,
  onOpenDiff,
  onOpenArtifact,
  onAnswerQuestion,
  onApprovePlan,
}: {
  run: Run;
  running: boolean;
  elapsed: string;
  onUndo: (run: Run) => void;
  onOpenDiff: (diff: DiffInfo, runId: string) => void;
  onOpenArtifact: (path: string) => void;
  onAnswerQuestion: (
    runId: string,
    item: Extract<ChatItem, { kind: "question" }>,
    answers: string[][],
  ) => void;
  onApprovePlan: (runId: string, itemId: string) => void;
}) {
  let lastText = -1;
  run.items.forEach((item, index) => {
    if (item.kind === "text" && item.content.trim()) lastText = index;
  });
  return (
    <div className="fade-up mb-8 space-y-2">
      <div className="flex justify-end">
        <div className="max-w-[560px] whitespace-pre-wrap rounded-[18px] bg-white/85 px-4 py-2.5 text-[15px] leading-[1.55] text-ink shadow-float">
          {run.prompt}
        </div>
      </div>

      {running && (
        <div className="flex items-center gap-2 px-1 py-0.5 text-[13.5px] text-muted">
          <span className="grid h-6 w-6 place-items-center rounded-full bg-white/85 shadow-float ring-1 ring-black/[0.04]">
            <Logo className="h-3.5 w-3.5 text-ink/70" />
          </span>
          <span>Working for {elapsed}</span>
        </div>
      )}

      {run.items.map((item, index) => (
        <ItemView
          key={item.id}
          item={item}
          runId={run.id}
          liveText={running && index === lastText}
          onOpenDiff={onOpenDiff}
          onOpenArtifact={onOpenArtifact}
          onAnswerQuestion={onAnswerQuestion}
          onApprovePlan={onApprovePlan}
        />
      ))}

      {run.error && (
        <div className="selectable rounded-[16px] border border-[#F1C9C0] bg-[#FDF4F1] px-4 py-2.5 text-[12px] leading-relaxed text-[#A2402F]">
          {run.error}
        </div>
      )}

      <div className="flex flex-wrap items-center gap-2 pt-0.5">
        {run.stats && run.stats.total_tokens > 0 && (
          <span
            className="text-[11px] text-faint/80"
            title={
              contextFill(run.stats) !== null
                ? `The last step read ${formatTokens(
                    run.stats.context_used ?? 0,
                  )} of the ${formatTokens(run.stats.context_tokens ?? 0)} context window.`
                : undefined
            }
          >
            {formatTokens(run.stats.total_tokens)} tokens
            {contextFill(run.stats) !== null ? ` · ctx ${contextFill(run.stats)}%` : ""}
          </span>
        )}
        {run.cancelled && <span className="text-[11px] text-faint">Stopped.</span>}
        {run.turnId && run.hasDiff && !run.undone && !run.running && (
          <button
            type="button"
            onClick={() => onUndo(run)}
            className="focus-ring flex items-center gap-1 rounded-lg border border-line px-2 py-0.5 text-[11px] text-muted transition hover:border-lineStrong hover:text-ink"
          >
            <Undo2 className="h-3 w-3" />
            Undo turn
          </button>
        )}
        {run.undone && (
          <span className="text-[11px] text-ok">{run.undoMessage ?? "Turn undone."}</span>
        )}
        {run.turnId && run.undoMessage && !run.undone && (
          <span className="text-[11px] text-danger">{run.undoMessage}</span>
        )}
      </div>
    </div>
  );
}

function ModelMenu({
  settings,
  onSelect,
  onManage,
  onClose,
}: {
  settings: SettingsView | null;
  onSelect: (id: string) => void;
  onManage: () => void;
  onClose: () => void;
}) {
  const current = activeProvider(settings);
  return (
    <div className="slide-up absolute bottom-full left-0 z-30 mb-2 w-[292px] overflow-hidden rounded-[10px] border border-line bg-panel p-1 shadow-pop">
      <div className="px-2 pb-1 pt-1.5 text-[11px] font-medium text-muted">Standard</div>
      <div className="thin-scroll max-h-64 overflow-y-auto">
        {settings?.providers.map((provider) => {
          const active = provider.id === current?.id;
          const ready = providerReady(provider);
          return (
            <button
              key={provider.id}
              type="button"
              onClick={() => {
                onSelect(provider.id);
                onClose();
              }}
              className={`flex h-9 w-full items-center gap-2 rounded-[7px] px-2 text-left transition ${
                active ? "bg-surface-2" : "hover:bg-surface-2"
              }`}
            >
              <span className="min-w-0 flex-1 truncate text-[13px] text-ink">
                {modelLabel(provider)}
              </span>
              {modelSeesImages(provider.model) && (
                <span className="shrink-0 text-faint" title="Can look at images and screenshots">
                  <Eye className="h-3.5 w-3.5" />
                </span>
              )}
              {!ready && (
                <span className="shrink-0 rounded-full bg-raised px-1.5 text-[10px] text-muted">
                  key
                </span>
              )}
              {active && <Check className="h-3.5 w-3.5 shrink-0 text-muted" />}
            </button>
          );
        })}
        {(!settings || settings.providers.length === 0) && (
          <div className="px-2 py-3 text-[12px] text-muted">No providers configured.</div>
        )}
      </div>
      {current && !modelSeesImages(current.model) && (
        <p className="mx-1 mb-1 rounded-[7px] bg-surface-2 px-2 py-1.5 text-[11px] leading-relaxed text-faint">
          Text-only model: it cannot see screenshots. Pick a vision model (marked with an eye —
          Claude, Gemini, GPT-4o…) for UI work.
        </p>
      )}
      <div className="mt-1 border-t border-line pt-1">
        <button
          type="button"
          onClick={() => {
            onManage();
            onClose();
          }}
          className="flex h-8 w-full items-center gap-2 rounded-[7px] px-2 text-[12px] text-muted transition hover:bg-surface-2 hover:text-ink"
        >
          <Settings2 className="h-3.5 w-3.5" />
          Manage providers
        </button>
      </div>
    </div>
  );
}

export function ChatPane({
  runs,
  runningId,
  workspace,
  hasKey,
  settings,
  contextPaths,
  queue,
  queuePaused,
  plan,
  attachments,
  goal,
  onClearGoal,
  onAttach,
  onRemoveAttachment,
  onOpenDiff,
  onOpenArtifact,
  onAnswerQuestion,
  onApprovePlan,
  onSend,
  onQueue,
  onSendNow,
  onSendQueued,
  onRemoveQueued,
  onMoveQueued,
  onResumeQueue,
  onPlanChange,
  onCancel,
  onUndo,
  onOpenFolder,
  onOpenSettings,
  onModelChange,
}: ChatPaneProps) {
  const [value, setValue] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [popup, setPopup] = useState<{
    kind: "mention" | "slash";
    start: number;
    end: number;
  } | null>(null);
  const [suggestions, setSuggestions] = useState<Suggestion[]>([]);
  const [highlight, setHighlight] = useState(0);
  const [modelOpen, setModelOpen] = useState(false);
  const scrollRef = useRef<HTMLDivElement>(null);
  const areaRef = useRef<HTMLTextAreaElement>(null);
  const stick = useRef(true);
  const [elapsed, setElapsed] = useState(0);

  useEffect(() => {
    if (!runningId) {
      setElapsed(0);
      return;
    }
    const started = Date.now();
    setElapsed(0);
    const timer = window.setInterval(() => {
      setElapsed(Math.floor((Date.now() - started) / 1000));
    }, 1000);
    return () => window.clearInterval(timer);
  }, [runningId]);
  const clock = `${Math.floor(elapsed / 60)}:${String(elapsed % 60).padStart(2, "0")}`;

  useEffect(() => {
    const element = scrollRef.current;
    if (element && stick.current) element.scrollTop = element.scrollHeight;
  }, [runs]);

  useEffect(() => {
    const area = areaRef.current;
    if (!area) return;
    area.style.height = "auto";
    area.style.height = `${Math.min(area.scrollHeight, 190)}px`;
  }, [value]);

  useEffect(() => {
    if (!modelOpen) return;
    const close = (event: MouseEvent) => {
      const target = event.target as HTMLElement;
      if (!target.closest("[data-model-menu]")) setModelOpen(false);
    };
    document.addEventListener("mousedown", close);
    return () => document.removeEventListener("mousedown", close);
  }, [modelOpen]);

  const refreshSuggestions = (text: string, caret: number) => {
    const before = text.slice(0, caret);

    const slash = /^\/([a-z]*)$/.exec(before);
    if (slash) {
      const query = slash[1].toLowerCase();
      const items = SLASH_COMMANDS.filter((command) =>
        command.command.slice(1).startsWith(query),
      ).map((command) => ({
        key: command.command,
        label: command.command,
        hint: command.description,
        insert: `${command.command} `,
      }));
      setSuggestions(items);
      setPopup(items.length > 0 ? { kind: "slash", start: 0, end: caret } : null);
      setHighlight(0);
      return;
    }

    const mention = /(^|\s)@([^\s@]*)$/.exec(before);
    if (mention) {
      const query = mention[2].toLowerCase();
      const start = caret - mention[2].length - 1;
      const items: Suggestion[] = [];
      if ("terminal".startsWith(query)) {
        items.push({
          key: "terminal",
          label: "@terminal",
          hint: "Last terminal output",
          insert: "@terminal ",
        });
      }
      for (const entry of contextPaths) {
        if (!entry.path.toLowerCase().includes(query)) continue;
        items.push({
          key: `${entry.isDir ? "dir" : "file"}:${entry.path}`,
          label: `@${entry.path}`,
          hint: entry.isDir ? "folder" : "file",
          insert: `@${entry.path} `,
        });
        if (items.length >= 12) break;
      }
      setSuggestions(items);
      setPopup(items.length > 0 ? { kind: "mention", start, end: caret } : null);
      setHighlight(0);
      return;
    }

    setPopup(null);
    setSuggestions([]);
  };

  const applySuggestion = (suggestion: Suggestion) => {
    if (!popup) return;
    const next = value.slice(0, popup.start) + suggestion.insert + value.slice(popup.end);
    const caret = popup.start + suggestion.insert.length;
    setValue(next);
    setPopup(null);
    setSuggestions([]);
    requestAnimationFrame(() => {
      const area = areaRef.current;
      if (!area) return;
      area.focus();
      area.setSelectionRange(caret, caret);
    });
  };

  const submit = async (text: string) => {
    const prompt = text.trim();
    if (!prompt) return;
    if (!workspace) {
      setError("Open a project folder first.");
      return;
    }
    // Local commands such as /skills and /compact need no model.
    if (!hasKey && !findSlashCommand(prompt)?.command.local) {
      setError("Add a model in Settings.");
      return;
    }
    setError(null);
    setPopup(null);
    if (runningId) {
      onQueue(prompt);
      setValue("");
      return;
    }
    try {
      await onSend(prompt);
      setValue("");
    } catch (caught) {
      setError(caught instanceof Error ? caught.message : String(caught));
    }
  };

  const mentions = Array.from(
    new Set(Array.from(value.matchAll(/@([A-Za-z0-9_./-]+)/g)).map((match) => match[1])),
  );
  const provider = activeProvider(settings);
  const running = runningId !== null;

  const composer = (
    <div className="relative w-full" data-model-menu>
      {popup && suggestions.length > 0 && (
        <div className="slide-up absolute bottom-full left-0 right-0 z-30 mb-2 max-h-64 overflow-y-auto rounded-[10px] border border-line bg-panel p-1 shadow-pop">
          <div className="flex items-center gap-1.5 px-2 pb-1 pt-1.5 text-[11px] font-medium text-muted">
            {popup.kind === "mention" ? (
              <AtSign className="h-2.5 w-2.5" />
            ) : (
              <Command className="h-2.5 w-2.5" />
            )}
            {popup.kind === "mention" ? "Attach context" : "Commands"}
          </div>
          {suggestions.map((suggestion, index) => (
            <button
              key={suggestion.key}
              type="button"
              onMouseDown={(event) => {
                event.preventDefault();
                applySuggestion(suggestion);
              }}
              onMouseEnter={() => setHighlight(index)}
              className={`flex w-full items-center gap-2 rounded-[7px] px-2 py-1.5 text-left transition ${
                index === highlight ? "bg-surface-2" : "hover:bg-surface-2"
              }`}
            >
              <span className="shrink-0 font-mono text-[12px] text-ink">
                {suggestion.label}
              </span>
              <span className="truncate text-[12px] text-muted">{suggestion.hint}</span>
            </button>
          ))}
        </div>
      )}

      {goal && (
        <div className="mb-2 flex items-center gap-2 rounded-[10px] border border-line bg-panel px-3 py-1.5 text-[12px] text-muted">
          <Target className="h-3.5 w-3.5 shrink-0 text-accent" />
          <span className="shrink-0 text-[11px] font-medium text-muted">Goal</span>
          <span className="min-w-0 flex-1 truncate" title={goal}>
            {goal}
          </span>
          <button
            type="button"
            onClick={onClearGoal}
            title="Clear goal"
            className="focus-ring grid h-5 w-5 shrink-0 place-items-center rounded-md text-faint transition hover:bg-raised hover:text-ink"
          >
            <X className="h-3 w-3" />
          </button>
        </div>
      )}

      {queue.length > 0 && (
        <div className="mb-2 overflow-hidden rounded-[10px] border border-line bg-panel">
          <div className="flex h-8 items-center gap-1.5 border-b border-line px-3 text-[11px] font-medium text-muted">
            Queue
            <span className="text-faint">{queue.length}</span>
            {queuePaused && <span className="text-[11px] text-accentSoft">paused after stop</span>}
            <div className="ml-auto flex items-center gap-1">
              {queuePaused && (
                <button
                  type="button"
                  onClick={onResumeQueue}
                  className="focus-ring h-5 rounded-md border border-line px-1.5 text-[11px] font-medium text-muted transition hover:bg-raised hover:text-ink"
                >
                  Resume
                </button>
              )}
              {!running && !queuePaused && (
                <span className="text-[11px] text-faint">sending next</span>
              )}
            </div>
          </div>
          {queue.map((item, index) => (
            <div
              key={item.id}
              className="group flex items-center gap-1 px-2 py-1 transition hover:bg-surface-2"
            >
              <span className="w-4 shrink-0 text-center font-mono text-[10px] text-faint">
                {index + 1}
              </span>
              <span className="min-w-0 flex-1 truncate text-[12px] text-muted" title={item.text}>
                {item.text}
              </span>
              <button
                type="button"
                onClick={() => onSendQueued(item.id)}
                title={
                  running
                    ? "Send now: stop this turn and send this message next"
                    : "Send now"
                }
                aria-label="Send this message now"
                className="focus-ring grid h-5 w-5 place-items-center rounded-md text-faint transition hover:bg-raised hover:text-accentSoft"
              >
                <Send className="h-3 w-3" />
              </button>
              <button
                type="button"
                onClick={() => onMoveQueued(item.id, -1)}
                disabled={index === 0}
                title="Move up"
                className="focus-ring grid h-5 w-5 place-items-center rounded-md text-faint transition hover:bg-raised hover:text-ink disabled:opacity-30"
              >
                <ChevronUp className="h-3 w-3" />
              </button>
              <button
                type="button"
                onClick={() => onMoveQueued(item.id, 1)}
                disabled={index === queue.length - 1}
                title="Move down"
                className="focus-ring grid h-5 w-5 place-items-center rounded-md text-faint transition hover:bg-raised hover:text-ink disabled:opacity-30"
              >
                <ChevronDown className="h-3 w-3" />
              </button>
              <button
                type="button"
                onClick={() => onRemoveQueued(item.id)}
                title="Remove from queue"
                className="focus-ring grid h-5 w-5 place-items-center rounded-md text-faint transition hover:bg-raised hover:text-danger"
              >
                <X className="h-3 w-3" />
              </button>
            </div>
          ))}
        </div>
      )}

      <div className="relative rounded-[28px] bg-white/95 shadow-composer ring-1 ring-black/[0.04] transition focus-within:ring-accent/35">
        <svg
          viewBox="0 0 600 24"
          preserveAspectRatio="none"
          aria-hidden
          className="pointer-events-none absolute -top-2 left-2 right-2 h-4 text-white/95"
        >
          <path
            d="M0 24 C 24 6, 48 20, 82 10 C 112 2, 136 20, 172 12 C 210 4, 236 20, 274 11 C 312 2, 338 20, 376 11 C 414 2, 442 20, 480 12 C 512 5, 540 18, 566 12 C 582 8, 592 16, 600 24 Z"
            fill="currentColor"
          />
        </svg>
        {attachments.length > 0 && (
          <div className="flex flex-wrap gap-1.5 px-3 pt-3">
            {attachments.map((file) => (
              <span
                key={file.path}
                className="flex h-6 max-w-[260px] items-center gap-1 rounded-full border border-line bg-surface-2 pl-2 pr-1 text-[12px] text-muted"
                title={file.path}
              >
                {file.kind === "image" && file.data_url ? (
                  <img
                    src={file.data_url}
                    alt={file.name}
                    className="h-4 w-4 shrink-0 rounded object-cover"
                  />
                ) : (
                  <FileText className="h-3 w-3 shrink-0 text-muted" />
                )}
                <span className="truncate">{file.name}</span>
                <span className="shrink-0 font-mono text-[10px] text-faint">
                  {formatSize(file.size)}
                </span>
                <button
                  type="button"
                  onClick={() => onRemoveAttachment(file.path)}
                  title="Remove attachment"
                  className="grid h-4 w-4 shrink-0 place-items-center rounded-full text-faint hover:bg-hover hover:text-ink"
                >
                  <X className="h-2.5 w-2.5" />
                </button>
              </span>
            ))}
          </div>
        )}

        {mentions.length > 0 && (
          <div className="flex flex-wrap gap-1.5 px-3 pt-3">
            {mentions.map((mention) => (
              <span
                key={mention}
                className="flex h-6 max-w-[240px] items-center gap-1 rounded-full border border-line bg-surface-2 pl-2 pr-1 text-[12px] text-muted"
              >
                <FileCode2 className="h-3 w-3 shrink-0 text-muted" />
                <span className="truncate font-mono">@{mention}</span>
                <button
                  type="button"
                  onClick={() =>
                    setValue((current) =>
                      current
                        .replace(`@${mention}`, "")
                        .replace(/[ \t]{2,}/g, " ")
                        .trimStart(),
                    )
                  }
                  className="grid h-4 w-4 shrink-0 place-items-center rounded-full text-faint hover:bg-hover hover:text-ink"
                >
                  <X className="h-2.5 w-2.5" />
                </button>
              </span>
            ))}
          </div>
        )}

        <textarea
          ref={areaRef}
          value={value}
          rows={1}
          onChange={(event) => {
            const next = event.target.value;
            setValue(next);
            refreshSuggestions(next, event.target.selectionStart);
          }}
          onClick={(event) =>
            refreshSuggestions(event.currentTarget.value, event.currentTarget.selectionStart)
          }
          onKeyUp={(event) => {
            if (["ArrowUp", "ArrowDown", "Enter", "Tab", "Escape"].includes(event.key)) return;
            refreshSuggestions(event.currentTarget.value, event.currentTarget.selectionStart);
          }}
          onKeyDown={(event) => {
            if (popup && suggestions.length > 0) {
              if (event.key === "ArrowDown") {
                event.preventDefault();
                setHighlight((current) => (current + 1) % suggestions.length);
                return;
              }
              if (event.key === "ArrowUp") {
                event.preventDefault();
                setHighlight(
                  (current) => (current - 1 + suggestions.length) % suggestions.length,
                );
                return;
              }
              if (event.key === "Enter" || event.key === "Tab") {
                event.preventDefault();
                applySuggestion(suggestions[highlight]);
                return;
              }
              if (event.key === "Escape") {
                event.preventDefault();
                setPopup(null);
                return;
              }
            }
            if (
              event.key === "Enter" &&
              (event.metaKey || event.ctrlKey) &&
              !event.nativeEvent.isComposing
            ) {
              event.preventDefault();
              if (!value.trim()) return;
              if (runningId) {
                onSendNow(value);
                setValue("");
              } else {
                void submit(value);
              }
              return;
            }
            if (event.key === "Enter" && !event.shiftKey && !event.nativeEvent.isComposing) {
              event.preventDefault();
              void submit(value);
            }
          }}
          placeholder={
            running
              ? "Type a message — added to the queue · ⌘↵ sends now"
              : !workspace
                ? "Open a project folder to begin"
                : plan
                  ? "Describe the task to plan…"
                  : "Follow up..."
          }
          className="max-h-[190px] min-h-[62px] w-full resize-none bg-transparent px-5 pb-1 pt-4 text-[15px] leading-[1.55] text-ink outline-none placeholder:text-placeholder"
          spellCheck={false}
        />

        <div className="flex items-center gap-1.5 px-3.5 pb-3 pt-1">
          <button
            type="button"
            onClick={onAttach}
            title="Attach files (up to 9, 25 MB each)"
            className="focus-ring grid h-10 w-10 shrink-0 place-items-center rounded-full bg-white text-ink shadow-float ring-1 ring-black/[0.05] transition hover:bg-surface-2"
          >
            <Plus className="h-[18px] w-[18px]" />
          </button>

          <div className="flex h-8 shrink-0 items-center gap-0.5 rounded-full bg-surface-2 p-0.5">
            <button
              type="button"
              onClick={() => onPlanChange(false)}
              aria-pressed={!plan}
              title="Build: change files"
              className={`focus-ring h-7 rounded-full px-3 text-[12px] font-medium transition ${
                plan ? "text-muted hover:text-ink" : "bg-white text-ink shadow-float"
              }`}
            >
              Build
            </button>
            <button
              type="button"
              onClick={() => onPlanChange(true)}
              aria-pressed={plan}
              title="Plan: read-only, no file changes"
              className={`focus-ring h-7 rounded-full px-3 text-[12px] font-medium transition ${
                plan ? "bg-white text-ink shadow-float" : "text-muted hover:text-ink"
              }`}
            >
              Plan
            </button>
          </div>

          <div className="relative min-w-0">
            <button
              type="button"
              onClick={() => setModelOpen((current) => !current)}
              className="focus-ring flex h-8 max-w-[300px] items-center gap-1.5 rounded-full px-2.5 text-[13px] font-semibold text-ink transition hover:bg-surface-2"
              title="Switch model"
            >
              <Sparkles className="h-3.5 w-3.5 shrink-0 text-muted" />
              <span className="max-w-[220px] truncate">
                {provider ? modelLabel(provider) : "Select model"}
              </span>
              <ChevronDown className="h-3 w-3 shrink-0 text-faint" />
            </button>
            {modelOpen && (
              <ModelMenu
                settings={settings}
                onSelect={(id) => void onModelChange(id)}
                onManage={onOpenSettings}
                onClose={() => setModelOpen(false)}
              />
            )}
          </div>

          <span className="min-w-0 flex-1 truncate text-right text-[12px]">
            {error ? (
              <span className="text-danger">{error}</span>
            ) : !hasKey && workspace ? (
              <button
                type="button"
                onClick={onOpenSettings}
                className="focus-ring text-accentSoft transition hover:underline"
              >
                Add a model in Settings
              </button>
            ) : null}
          </span>

          {running ? (
            <button
              type="button"
              onClick={onCancel}
              title="Stop"
              className="focus-ring grid h-10 w-[56px] shrink-0 place-items-center rounded-full bg-accent text-white shadow-glow transition hover:bg-accentHover"
            >
              <Pause className="h-3.5 w-3.5 fill-current" />
            </button>
          ) : (
            <button
              type="button"
              onClick={() => void submit(value)}
              disabled={!value.trim()}
              className="focus-ring grid h-10 w-[56px] shrink-0 place-items-center rounded-full bg-accent text-white shadow-glow transition hover:bg-accentHover disabled:bg-accent/30 disabled:text-white/80 disabled:shadow-none"
              title="Send"
            >
              <ArrowUp className="h-[18px] w-[18px]" />
            </button>
          )}
        </div>
      </div>
    </div>
  );

  if (runs.length === 0) {
    const tips = [
      {
        title: "Plan first",
        body: "Switch to Plan to read and plan without edits.",
        icon: <ListChecks className="h-4 w-4" />,
      },
      {
        title: "Local files",
        body: "Shaurya reads and changes only the project you open.",
        icon: <FolderOpen className="h-4 w-4" />,
      },
      {
        title: "Terminal",
        body: "Run commands in the panel on the right.",
        icon: <Terminal className="h-4 w-4" />,
      },
    ];
    const prompts = [
      "Explain this project",
      "Find and fix type errors",
      "Review my changes",
      "Add a feature",
    ];
    return (
      <div className="fm-sky relative flex min-h-0 flex-1 flex-col overflow-hidden">
        <WinterScene />
        <div
          ref={scrollRef}
          onScroll={() => {
            const element = scrollRef.current;
            if (!element) return;
            stick.current =
              element.scrollHeight - element.scrollTop - element.clientHeight < 140;
          }}
          className="thin-scroll relative z-10 min-h-0 flex-1 overflow-y-auto"
        >
          <div className="mx-auto flex min-h-full w-full max-w-[768px] flex-col items-center px-7 pb-10 pt-[50px]">
          <Logo className="h-8 w-8 text-accent" />
          <h1 className="mt-3 text-center text-[22px] font-[560] leading-[1.3] tracking-[-0.02em] text-ink">
            What can I help build?
          </h1>

          <button
            type="button"
            onClick={onOpenFolder}
            title={workspace?.path ?? "Open a project folder"}
            className="focus-ring mt-4 flex h-9 items-center gap-1.5 rounded-full bg-white/85 px-4 text-[13px] font-medium text-ink shadow-float backdrop-blur-sm transition hover:bg-white"
          >
            <FolderOpen className="h-3.5 w-3.5 text-muted" />
            {workspace?.name ?? "New project"}
            <ChevronDown className="h-3 w-3 text-muted" />
          </button>

          <div className="mt-4 w-full">{composer}</div>

          <div className="mt-6 grid w-full grid-cols-1 gap-3 sm:grid-cols-3">
            {tips.map((tip) => (
              <div
                key={tip.title}
                className="min-h-[108px] rounded-[18px] bg-white/70 p-3.5 text-left shadow-float backdrop-blur-sm"
              >
                <div className="text-[13px] font-[560] text-ink">{tip.title}</div>
                <p className="mt-1 text-[12px] leading-[1.5] text-muted">{tip.body}</p>
                <div className="mt-3 grid h-9 w-9 place-items-center rounded-[7px] bg-surface-2 text-muted">
                  {tip.icon}
                </div>
              </div>
            ))}
          </div>

          <div className="mt-6 w-full text-left">
            <h2 className="text-[14px] font-[560] text-ink">Start with a prompt</h2>
            <div className="mt-2.5 grid w-full grid-cols-2 gap-2.5 sm:grid-cols-4">
              {prompts.map((prompt) => (
                <button
                  key={prompt}
                  type="button"
                  onClick={() => void submit(prompt)}
                  className="focus-ring rounded-[18px] bg-white/70 p-2.5 text-left shadow-float backdrop-blur-sm transition hover:bg-white"
                >
                  <span className="grid h-[56px] place-items-center rounded-[7px] bg-surface-2 text-muted">
                    <Sparkles className="h-4 w-4" />
                  </span>
                  <span className="mt-2 block truncate text-[12px] text-ink">{prompt}</span>
                </button>
              ))}
            </div>
          </div>
          </div>
        </div>
      </div>
    );
  }

  return (
    <div className="fm-sky relative flex min-h-0 flex-1 flex-col overflow-hidden">
      <WinterScene />
      <div
        ref={scrollRef}
        onScroll={() => {
          const element = scrollRef.current;
          if (!element) return;
          stick.current =
            element.scrollHeight - element.scrollTop - element.clientHeight < 140;
        }}
        className="thin-scroll relative z-10 min-h-0 flex-1 overflow-y-auto"
      >
        <div className="mx-auto w-full max-w-[768px] px-7 pb-4 pt-6">
          {runs.map((run) => (
            <RunView
              key={run.id}
              run={run}
              running={run.id === runningId}
              elapsed={clock}
              onUndo={onUndo}
              onOpenDiff={onOpenDiff}
              onOpenArtifact={onOpenArtifact}
              onAnswerQuestion={onAnswerQuestion}
              onApprovePlan={onApprovePlan}
            />
          ))}
          <div className="h-1" />
        </div>
      </div>

      <div className="relative z-10 shrink-0 px-7 pb-1 pt-1">
        <div className="mx-auto w-full max-w-[768px]">
          {composer}
          <div className="flex items-center justify-between px-3 pb-1 pt-2.5 text-[12px] text-faint">
            <span className="flex items-center gap-1.5">
              <FolderOpen className="h-3.5 w-3.5" />
              <span className="max-w-[240px] truncate">{workspace?.name}</span>
            </span>
            <button
              type="button"
              onClick={() => onPlanChange(!plan)}
              title="Toggle Plan mode"
              className="flex items-center gap-1.5 transition hover:text-ink"
            >
              <Hand className="h-3.5 w-3.5" />
              {plan ? "Plan: On" : "Plan: Off"}
            </button>
          </div>
        </div>
      </div>
    </div>
  );
}
