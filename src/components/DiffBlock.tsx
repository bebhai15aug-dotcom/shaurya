import { useState } from "react";
import { ChevronRight, Columns2, GitCompare } from "lucide-react";
import type { DiffInfo } from "../types";

function lineClass(line: string): string {
  if (line.startsWith("+++") || line.startsWith("---")) return "text-faint";
  if (line.startsWith("@@")) return "bg-accent/[0.055] text-accentSoft/80";
  if (line.startsWith("+")) return "bg-ok/[0.07] text-accentSoft";
  if (line.startsWith("-")) return "bg-danger/[0.065] text-danger";
  return "text-faint";
}

interface DiffBlockProps {
  diff: DiffInfo;
  compact?: boolean;
  onOpen?: () => void;
}

export function DiffBlock({ diff, compact = false, onOpen }: DiffBlockProps) {
  // In the chat a diff starts folded: the row names the file, the counts and
  // two buttons. The code shows only when the user asks for it.
  const [open, setOpen] = useState(!compact);
  const lines = diff.diff.replace(/\n$/, "").split("\n");
  return (
    <div className="overflow-hidden rounded-lg border border-line bg-panel">
      <div className="flex h-[30px] items-center gap-1.5 border-b border-line px-2.5">
        <GitCompare className="h-3 w-3 shrink-0 text-accent/70" />
        <span className="min-w-0 truncate font-mono text-[11px] text-muted">
          {diff.path}
        </span>
        <span className="ml-auto shrink-0 font-mono text-[11px] text-ok/90">
          +{diff.added}
        </span>
        <span className="shrink-0 font-mono text-[11px] text-danger/90">
          −{diff.removed}
        </span>
        {compact && (
          <button
            type="button"
            onClick={() => setOpen((value) => !value)}
            className="focus-ring ml-1 flex h-5 items-center gap-0.5 rounded-lg border border-line px-1.5 text-[11px] text-muted transition hover:border-lineStrong hover:text-ink"
          >
            <ChevronRight
              className={`h-2.5 w-2.5 transition-transform ${open ? "rotate-90" : ""}`}
            />
            {open ? "Hide" : "View"}
          </button>
        )}
        {onOpen && (
          <button
            type="button"
            onClick={onOpen}
            className="focus-ring ml-1 flex h-5 items-center gap-1 rounded-lg border border-line px-1.5 text-[11px] text-muted transition hover:border-lineStrong hover:text-ink"
            title="Open side-by-side diff"
          >
            <Columns2 className="h-2.5 w-2.5" />
            Open
          </button>
        )}
      </div>
      {open && (
        <div
          className={`selectable overflow-auto font-mono text-[11px] leading-[1.6] ${
            compact ? "max-h-40" : "max-h-72"
          }`}
        >
          <div className="min-w-max py-1">
            {lines.map((line, index) => (
              <div key={index} className={`whitespace-pre px-2.5 ${lineClass(line)}`}>
                {line || " "}
              </div>
            ))}
          </div>
        </div>
      )}
    </div>
  );
}
