import { Check, ChevronRight, FileCode2, GitCompare, Save, Undo2, X } from "lucide-react";
import { languageLabel } from "../lib/languages";
import type { DiffTab, EditorTab, FileTab } from "../types";
import { CodeEditor } from "./CodeEditor";
import { DiffViewer } from "./DiffViewer";

interface EditorAreaProps {
  tab: EditorTab;
  saving: boolean;
  busy: boolean;
  onChange: (tab: FileTab, content: string) => void;
  onSave: (tab: FileTab) => void;
  onClose: () => void;
  onAccept: (tab: DiffTab) => void;
  onReject: (tab: DiffTab) => void;
  onUndo: (tab: DiffTab) => void;
}

function splitPath(path: string): { dir: string; name: string } {
  const cut = path.lastIndexOf("/");
  return cut === -1
    ? { dir: "", name: path }
    : { dir: path.slice(0, cut), name: path.slice(cut + 1) };
}

export function EditorArea({
  tab,
  saving,
  busy,
  onChange,
  onSave,
  onClose,
  onAccept,
  onReject,
  onUndo,
}: EditorAreaProps) {
  if (tab.kind === "file") {
    const dirty = tab.content !== tab.saved;
    const { dir, name } = splitPath(tab.path);
    return (
      <div className="flex min-h-0 flex-1 flex-col">
        <div className="flex h-[34px] shrink-0 items-center gap-1.5 border-b border-line px-3">
          <FileCode2 className="h-3.5 w-3.5 shrink-0 text-[#2f5f9e]" />
          {dir && (
            <>
              <span className="min-w-0 truncate font-mono text-[11px] text-faint/80">{dir}</span>
              <ChevronRight className="h-3 w-3 shrink-0 text-faint/45" />
            </>
          )}
          <span className="truncate font-mono text-[11px] text-ink">{name}</span>
          <span className="ml-0.5 shrink-0 text-[11px] font-medium uppercase tracking-[0.08em] text-faint/70">
            {languageLabel(tab.path)}
          </span>
          {tab.truncated && (
            <span className="shrink-0 text-[11px] text-accent/70">read-only view</span>
          )}
          <div className="ml-auto flex shrink-0 items-center gap-1.5">
            {dirty && !tab.truncated && (
              <button
                type="button"
                onClick={() => onSave(tab)}
                disabled={saving}
                className="focus-ring flex h-[24px] items-center gap-1.5 rounded-lg bg-accent px-2.5 text-[11px] font-medium text-white transition hover:bg-accentHover disabled:opacity-60"
                title="Save file (⌘S)"
              >
                <Save className="h-3 w-3" />
                {saving ? "Saving" : "Save"}
              </button>
            )}
            <button
              type="button"
              onClick={onClose}
              className="focus-ring grid h-[24px] w-[24px] place-items-center rounded-lg text-faint transition hover:bg-raised hover:text-ink"
              title="Close editor"
            >
              <X className="h-3.5 w-3.5" />
            </button>
          </div>
        </div>
        <CodeEditor
          key={tab.key}
          value={tab.content}
          path={tab.path}
          onChange={(content) => onChange(tab, content)}
          onSave={() => onSave(tab)}
        />
      </div>
    );
  }

  return (
    <div className="flex min-h-0 flex-1 flex-col">
      <div className="flex h-[34px] shrink-0 items-center gap-1.5 border-b border-line px-3">
        <GitCompare className="h-3.5 w-3.5 shrink-0 text-accent/75" />
        <span className="truncate font-mono text-[11px] text-muted">{tab.path}</span>
        {tab.accepted && (
          <span className="flex shrink-0 items-center gap-1 rounded-lg border border-ok/20 bg-ok/[0.07] px-1.5 py-0.5 text-[11px] text-ok">
            <Check className="h-2.5 w-2.5" />
            accepted
          </span>
        )}
        <div className="ml-auto flex shrink-0 items-center gap-1.5">
          <button
            type="button"
            onClick={() => onAccept(tab)}
            disabled={tab.accepted || tab.rejected || busy}
            className="focus-ring flex h-[26px] items-center gap-1.5 rounded-lg border border-ok/20 bg-ok/[0.07] px-2 text-[11px] text-accentSoft transition hover:bg-ok/[0.12] disabled:opacity-40"
          >
            <Check className="h-3 w-3" />
            Accept
          </button>
          <button
            type="button"
            onClick={() => onReject(tab)}
            disabled={tab.accepted || tab.rejected || busy}
            className="focus-ring flex h-[26px] items-center gap-1.5 rounded-lg border border-danger/20 bg-danger/[0.06] px-2 text-[11px] text-danger transition hover:bg-danger/[0.12] disabled:opacity-40"
          >
            <X className="h-3 w-3" />
            Reject
          </button>
          <button
            type="button"
            onClick={() => onUndo(tab)}
            disabled={busy}
            className="focus-ring flex h-[26px] items-center gap-1.5 rounded-lg border border-line px-2 text-[11px] text-muted transition hover:border-lineStrong hover:text-ink disabled:opacity-40"
            title="Restore every file from this turn"
          >
            <Undo2 className="h-3 w-3" />
            Undo
          </button>
          <span className="mx-1 h-4 w-px bg-raised" />
          <button
            type="button"
            onClick={onClose}
            className="focus-ring grid h-[26px] w-[26px] place-items-center rounded-lg text-faint transition hover:bg-raised hover:text-ink"
            title="Close diff"
          >
            <X className="h-3.5 w-3.5" />
          </button>
        </div>
      </div>
      <DiffViewer key={tab.key} path={tab.path} before={tab.before} after={tab.after} />
    </div>
  );
}
