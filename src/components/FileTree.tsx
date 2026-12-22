import { useMemo, useState } from "react";
import {
  ChevronRight,
  File,
  FileCode2,
  FileJson,
  FileText,
  Folder,
  FolderOpen,
  Image,
  RefreshCw,
  Search,
  X,
} from "lucide-react";
import type { TreeNode, WorkspaceInfo } from "../types";

export function countFiles(nodes: TreeNode[]): number {
  let total = 0;
  for (const node of nodes) {
    if (node.is_dir) total += countFiles(node.children ?? []);
    else total += 1;
  }
  return total;
}

function flattenFiles(nodes: TreeNode[], query: string): TreeNode[] {
  const out: TreeNode[] = [];
  for (const node of nodes) {
    if (node.is_dir) out.push(...flattenFiles(node.children ?? [], query));
    else if (node.path.toLowerCase().includes(query)) out.push(node);
  }
  return out;
}

function FileGlyph({ name }: { name: string }) {
  const extension = name.split(".").pop()?.toLowerCase() ?? "";
  const shared = "h-3.5 w-3.5 shrink-0";
  if (["ts", "tsx", "js", "jsx", "rs", "py", "go", "swift", "css", "html"].includes(extension)) {
    return <FileCode2 className={`${shared} text-[#2f5f9e]`} />;
  }
  if (extension === "json") return <FileJson className={`${shared} text-[#b0641e]`} />;
  if (["md", "txt", "toml", "yaml", "yml"].includes(extension)) {
    return <FileText className={`${shared} text-muted`} />;
  }
  if (["png", "jpg", "jpeg", "gif", "webp", "svg", "icns"].includes(extension)) {
    return <Image className={`${shared} text-[#9b4d8f]`} />;
  }
  return <File className={`${shared} text-faint`} />;
}

function TreeRow({
  node,
  depth,
  open,
  onToggle,
  onOpenFile,
}: {
  node: TreeNode;
  depth: number;
  open: Set<string>;
  onToggle: (path: string) => void;
  onOpenFile: (path: string) => void;
}) {
  const isOpen = open.has(node.path);
  return (
    <div>
      <button
        type="button"
        onClick={() => (node.is_dir ? onToggle(node.path) : onOpenFile(node.path))}
        className="flex h-[26px] w-full items-center gap-1.5 rounded-lg pr-2 text-left text-[12px] text-muted transition hover:bg-surface-2 hover:text-ink"
        style={{ paddingLeft: `${4 + depth * 11}px` }}
        title={node.path}
      >
        {node.is_dir ? (
          <>
            <ChevronRight
              className={`h-3 w-3 shrink-0 text-faint transition-transform ${
                isOpen ? "rotate-90" : ""
              }`}
            />
            {isOpen ? (
              <FolderOpen className="h-3.5 w-3.5 shrink-0 text-muted" />
            ) : (
              <Folder className="h-3.5 w-3.5 shrink-0 text-faint" />
            )}
          </>
        ) : (
          <>
            <span className="w-3 shrink-0" />
            <FileGlyph name={node.name} />
          </>
        )}
        <span className="truncate">{node.name}</span>
      </button>
      {node.is_dir && isOpen && (node.children ?? []).length > 0 && (
        <div className="ml-[15px] border-l border-line pl-0.5">
          {(node.children ?? []).map((child) => (
            <TreeRow
              key={child.path}
              node={child}
              depth={depth + 1}
              open={open}
              onToggle={onToggle}
              onOpenFile={onOpenFile}
            />
          ))}
        </div>
      )}
    </div>
  );
}

export function FileTree({
  workspace,
  onOpenFile,
  onRefresh,
}: {
  workspace: WorkspaceInfo | null;
  onOpenFile: (path: string) => void;
  onRefresh: () => void;
}) {
  const [open, setOpen] = useState<Set<string>>(new Set());
  const [query, setQuery] = useState("");

  const total = useMemo(() => (workspace ? countFiles(workspace.tree) : 0), [workspace]);
  const matches = useMemo(() => {
    if (!workspace || query.trim() === "") return [];
    return flattenFiles(workspace.tree, query.trim().toLowerCase()).slice(0, 200);
  }, [workspace, query]);

  const toggle = (path: string) => {
    setOpen((previous) => {
      const next = new Set(previous);
      if (next.has(path)) next.delete(path);
      else next.add(path);
      return next;
    });
  };

  if (!workspace) {
    return (
      <div className="flex flex-1 flex-col items-center justify-center gap-2 px-5 text-center">
        <Folder className="h-6 w-6 text-faint" />
        <p className="text-[11px] leading-relaxed text-faint">Open a project to see its files.</p>
      </div>
    );
  }

  return (
    <>
      <div className="shrink-0 px-2 pb-2 pt-2">
        <div className="flex h-8 items-center gap-2 rounded-lg border border-line bg-panel px-2 transition focus-within:border-lineStrong">
          <Search className="h-3 w-3 shrink-0 text-faint" />
          <input
            value={query}
            onChange={(event) => setQuery(event.target.value)}
            placeholder="Find a file"
            spellCheck={false}
            className="h-full w-full bg-transparent text-[12px] text-ink/90 outline-none placeholder:text-faint"
          />
          {query ? (
            <button type="button" onClick={() => setQuery("")} className="text-faint hover:text-ink">
              <X className="h-3 w-3" />
            </button>
          ) : (
            <button
              type="button"
              onClick={onRefresh}
              className="text-faint transition hover:text-ink"
              title="Refresh files"
            >
              <RefreshCw className="h-3 w-3" />
            </button>
          )}
        </div>
      </div>

      <div className="thin-scroll min-h-0 flex-1 overflow-y-auto px-1.5 pb-3">
        {query.trim() !== "" ? (
          matches.length === 0 ? (
            <div className="px-2 py-5 text-[11px] text-faint">No files match.</div>
          ) : (
            matches.map((node) => (
              <button
                key={node.path}
                type="button"
                onClick={() => onOpenFile(node.path)}
                className="flex h-[26px] w-full items-center gap-1.5 rounded-lg px-2 text-left text-[12px] text-muted transition hover:bg-surface-2 hover:text-ink"
                title={node.path}
              >
                <FileGlyph name={node.name} />
                <span className="truncate">{node.path}</span>
              </button>
            ))
          )
        ) : workspace.tree.length === 0 ? (
          <div className="px-2 py-5 text-[11px] leading-relaxed text-faint">This folder is empty.</div>
        ) : (
          workspace.tree.map((node) => (
            <TreeRow
              key={node.path}
              node={node}
              depth={0}
              open={open}
              onToggle={toggle}
              onOpenFile={onOpenFile}
            />
          ))
        )}
      </div>

      <div className="flex h-8 shrink-0 items-center gap-2 border-t border-line px-3">
        <span className="truncate text-[11px] text-faint">{workspace.name}</span>
        <span className="ml-auto shrink-0 text-[11px] text-faint">{total} files</span>
      </div>
    </>
  );
}
