import { useMemo, useState } from "react";
import {
  Archive,
  ArchiveRestore,
  ChevronRight,
  FolderOpen,
  FolderPlus,
  Loader2,
  Trash2,
} from "lucide-react";
import type { Project } from "../types";
import { relativeTime } from "../lib/format";

interface ProjectHomeProps {
  projects: Project[];
  busy: string | null;
  onAdd: () => void;
  onOpen: (path: string) => void;
  onArchive: (path: string, archived: boolean) => void;
  onRemove: (path: string) => void;
}

function lastOpened(project: Project): string {
  if (!project.opened_at) return "not opened yet";
  return `opened ${relativeTime(project.opened_at)}`;
}

function ProjectRow({
  project,
  busy,
  onOpen,
  onArchive,
  onRemove,
}: {
  project: Project;
  busy: boolean;
  onOpen: (path: string) => void;
  onArchive: (path: string, archived: boolean) => void;
  onRemove: (path: string) => void;
}) {
  return (
    <div className="group flex items-center gap-3 rounded-[10px] border border-line bg-panel px-3 py-2.5 transition hover:border-lineStrong hover:bg-raised/40">
      <button
        type="button"
        onClick={() => onOpen(project.path)}
        className="flex min-w-0 flex-1 items-center gap-3 text-left"
        title={project.path}
      >
        <span className="grid h-8 w-8 shrink-0 place-items-center rounded-lg bg-raised text-muted">
          <FolderOpen className="h-4 w-4" />
        </span>
        <span className="min-w-0">
          <span className="block truncate text-[13px] font-medium text-ink">
            {project.name}
          </span>
          <span className="mt-0.5 block truncate text-[11px] text-faint">
            {project.archived ? `archived · ${lastOpened(project)}` : lastOpened(project)}
          </span>
        </span>
      </button>

      {busy && <Loader2 className="h-3.5 w-3.5 shrink-0 animate-spin text-accent" />}

      <div className="flex shrink-0 items-center gap-1 opacity-0 transition group-hover:opacity-100 focus-within:opacity-100">
        <button
          type="button"
          onClick={() => onArchive(project.path, !project.archived)}
          className="focus-ring grid h-7 w-7 place-items-center rounded-lg text-faint transition hover:bg-raised hover:text-ink"
          title={project.archived ? "Restore project" : "Archive project"}
        >
          {project.archived ? (
            <ArchiveRestore className="h-3.5 w-3.5" />
          ) : (
            <Archive className="h-3.5 w-3.5" />
          )}
        </button>
        <button
          type="button"
          onClick={() => onRemove(project.path)}
          className="focus-ring grid h-7 w-7 place-items-center rounded-lg text-faint transition hover:bg-raised hover:text-danger"
          title="Remove from the list (files stay on disk)"
        >
          <Trash2 className="h-3.5 w-3.5" />
        </button>
      </div>
    </div>
  );
}

export function ProjectHome({
  projects,
  busy,
  onAdd,
  onOpen,
  onArchive,
  onRemove,
}: ProjectHomeProps) {
  const [showArchived, setShowArchived] = useState(false);

  const active = useMemo(
    () =>
      projects
        .filter((project) => !project.archived)
        .sort((left, right) => right.opened_at - left.opened_at),
    [projects],
  );
  const archived = useMemo(
    () =>
      projects
        .filter((project) => project.archived)
        .sort((left, right) => right.opened_at - left.opened_at),
    [projects],
  );

  return (
    <div className="thin-scroll flex min-h-0 flex-1 justify-center overflow-y-auto px-7 py-[52px]">
      <div className="w-full max-w-[640px]">
        <div className="flex items-start gap-3">
          <div className="min-w-0">
            <h1 className="text-[22px] font-[560] tracking-[-0.02em] text-ink">Projects</h1>
            <p className="mt-1.5 text-[13px] leading-relaxed text-muted">
              Open a folder to start a chat. Shaurya reads and edits only inside that folder.
            </p>
          </div>
          <button
            type="button"
            onClick={onAdd}
            className="focus-ring ml-auto flex h-8 shrink-0 items-center gap-1.5 rounded-lg bg-accent px-3 text-[12px] font-medium text-white transition hover:bg-accentHover"
          >
            <FolderPlus className="h-3.5 w-3.5" />
            Add project
          </button>
        </div>

        <div className="mt-6 flex flex-col gap-2">
          {active.length === 0 ? (
            <div className="rounded-[10px] border border-dashed border-line px-4 py-10 text-center">
              <FolderOpen className="mx-auto h-6 w-6 text-faint" />
              <p className="mt-3 text-[12px] text-muted">No projects yet.</p>
              <button
                type="button"
                onClick={onAdd}
                className="focus-ring mt-3 rounded-lg border border-line px-3 py-1.5 text-[12px] text-ink transition hover:border-lineStrong hover:bg-raised"
              >
                Add your first project
              </button>
            </div>
          ) : (
            active.map((project) => (
              <ProjectRow
                key={project.path}
                project={project}
                busy={busy === project.path}
                onOpen={onOpen}
                onArchive={onArchive}
                onRemove={onRemove}
              />
            ))
          )}
        </div>

        {archived.length > 0 && (
          <div className="mt-6">
            <button
              type="button"
              onClick={() => setShowArchived((value) => !value)}
              className="flex items-center gap-1.5 text-[11px] font-medium text-faint transition hover:text-ink"
            >
              <ChevronRight
                className={`h-3 w-3 transition-transform ${showArchived ? "rotate-90" : ""}`}
              />
              Archived ({archived.length})
            </button>
            {showArchived && (
              <div className="mt-2 flex flex-col gap-1.5">
                {archived.map((project) => (
                  <ProjectRow
                    key={project.path}
                    project={project}
                    busy={busy === project.path}
                    onOpen={onOpen}
                    onArchive={onArchive}
                    onRemove={onRemove}
                  />
                ))}
              </div>
            )}
          </div>
        )}

        <p className="mt-6 text-[11px] leading-relaxed text-faint">
          Archiving hides a project from this list. Removing drops its row here; the folder
          and its files are never deleted.
        </p>
      </div>
    </div>
  );
}
