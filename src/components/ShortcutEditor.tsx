import { useEffect, useState } from "react";
import { Check, Pencil, RotateCcw } from "lucide-react";
import {
  SHORTCUT_DEFAULTS,
  SHORTCUT_LABELS,
  comboFromEvent,
  describeShortcut,
  loadShortcuts,
  saveShortcuts,
  type ShortcutAction,
  type ShortcutMap,
} from "../lib/shortcuts";

/// Shortcuts are stored in the browser store, not in settings.json, so this
/// editor saves on its own and tells the window when it changed.
export function ShortcutEditor() {
  const [map, setMap] = useState<ShortcutMap>(loadShortcuts);
  const [recording, setRecording] = useState<ShortcutAction | null>(null);

  useEffect(() => {
    if (!recording) return;
    const onKey = (event: KeyboardEvent) => {
      event.preventDefault();
      event.stopPropagation();
      if (event.key === "Escape") {
        setRecording(null);
        return;
      }
      const combo = comboFromEvent(event);
      if (!combo) return;
      const next = { ...map, [recording]: combo };
      setMap(next);
      saveShortcuts(next);
      setRecording(null);
    };
    window.addEventListener("keydown", onKey, true);
    return () => window.removeEventListener("keydown", onKey, true);
  }, [recording, map]);

  const change = (action: ShortcutAction, combo: string) => {
    const next = { ...map, [action]: combo };
    setMap(next);
    saveShortcuts(next);
  };

  return (
    <div className="space-y-1">
      {SHORTCUT_LABELS.map((entry) => {
        const combo = map[entry.id];
        const isDefault = combo === SHORTCUT_DEFAULTS[entry.id];
        const busy = recording === entry.id;
        return (
          <div
            key={entry.id}
            className="flex items-center gap-2 rounded-[10px] border border-line bg-panel px-3 py-2"
          >
            <div className="min-w-0 flex-1">
              <div className="truncate text-[13px] text-ink">{entry.label}</div>
              <div className="truncate text-[12px] text-muted">{entry.hint}</div>
            </div>
            <kbd
              className={`shrink-0 rounded-md border px-1.5 py-0.5 font-mono text-[12px] ${
                busy
                  ? "border-accent/50 bg-accent/10 text-accent"
                  : "border-line bg-panel text-muted"
              }`}
            >
              {busy ? "Press keys…" : describeShortcut(combo)}
            </kbd>
            <button
              type="button"
              onClick={() => setRecording(busy ? null : entry.id)}
              aria-label={busy ? `Cancel changing ${entry.label}` : `Change ${entry.label}`}
              className="focus-ring grid h-7 w-7 shrink-0 place-items-center rounded-lg text-faint transition hover:bg-raised hover:text-ink"
              title={busy ? "Cancel" : "Change this shortcut"}
            >
              {busy ? <Check className="h-3.5 w-3.5" /> : <Pencil className="h-3.5 w-3.5" />}
            </button>
            <button
              type="button"
              onClick={() => change(entry.id, SHORTCUT_DEFAULTS[entry.id])}
              disabled={isDefault}
              aria-label={`Reset ${entry.label} to the default`}
              className="focus-ring grid h-7 w-7 shrink-0 place-items-center rounded-lg text-faint transition hover:bg-raised hover:text-ink disabled:opacity-25"
              title="Reset to the default"
            >
              <RotateCcw className="h-3.5 w-3.5" />
            </button>
          </div>
        );
      })}
      <p className="pt-1.5 text-[12px] leading-relaxed text-muted">
        Click the pencil, then press the new key combination. Escape cancels.
      </p>
    </div>
  );
}
