import { useEffect, useRef } from "react";
import { MergeView } from "@codemirror/merge";
import { EditorState } from "@codemirror/state";
import { EditorView, lineNumbers } from "@codemirror/view";
import { shauryaEditorTheme } from "../lib/editorTheme";
import { languageFor } from "../lib/languages";

interface DiffViewerProps {
  path: string;
  before: string;
  after: string;
}

export function DiffViewer({ path, before, after }: DiffViewerProps) {
  const holder = useRef<HTMLDivElement>(null);

  useEffect(() => {
    if (!holder.current) return;
    const language = languageFor(path);
    const shared = [
      lineNumbers(),
      shauryaEditorTheme,
      EditorState.readOnly.of(true),
      EditorView.editable.of(false),
      ...(language ? [language] : []),
    ];
    const merge = new MergeView({
      a: { doc: before, extensions: shared },
      b: { doc: after, extensions: shared },
      parent: holder.current,
      highlightChanges: true,
      gutter: true,
    });
    return () => merge.destroy();
  }, [path, before, after]);

  return (
    <div className="flex min-h-0 flex-1 flex-col">
      <div className="flex h-[29px] shrink-0 items-center gap-2 border-b border-line bg-panel px-3">
        <span className="flex items-center gap-1.5 text-[11px] font-medium uppercase tracking-[0.1em] text-danger/80">
          <span className="h-1.5 w-1.5 rounded-full bg-danger/60" />
          Before
        </span>
        <span className="h-3 w-px bg-raised" />
        <span className="flex items-center gap-1.5 text-[11px] font-medium uppercase tracking-[0.1em] text-accentSoft/80">
          <span className="h-1.5 w-1.5 rounded-full bg-ok/60" />
          After
        </span>
        <span className="ml-auto truncate font-mono text-[11px] text-faint">{path}</span>
      </div>
      <div ref={holder} className="merge-host min-h-0 flex-1 overflow-hidden" />
    </div>
  );
}
