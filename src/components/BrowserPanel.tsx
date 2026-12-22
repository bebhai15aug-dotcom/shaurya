import { useCallback, useEffect, useRef, useState } from "react";
import { invoke } from "@tauri-apps/api/core";
import { ArrowLeft, ArrowRight, RotateCw, X } from "lucide-react";

interface BrowserPanelProps {
  visible: boolean;
  startUrl: string;
  onClose: () => void;
}

export function BrowserPanel({ visible, startUrl, onClose }: BrowserPanelProps) {
  const frameRef = useRef<HTMLDivElement>(null);
  const inputRef = useRef<HTMLInputElement>(null);
  const lastBounds = useRef("");
  const [draft, setDraft] = useState(startUrl);
  const [opened, setOpened] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const applyBounds = useCallback(
    async (show: boolean) => {
      const frame = frameRef.current;
      if (!frame) return;
      const rect = frame.getBoundingClientRect();
      const key = `${Math.round(rect.x)}:${Math.round(rect.y)}:${Math.round(rect.width)}:${Math.round(rect.height)}:${show}`;
      if (key === lastBounds.current) return;
      lastBounds.current = key;
      try {
        await invoke("browser_bounds", {
          x: rect.x,
          y: rect.y,
          width: rect.width,
          height: rect.height,
          visible: show,
        });
      } catch {
        // The panel can close while a resize is in flight.
      }
    },
    [],
  );

  useEffect(() => {
    const frame = frameRef.current;
    if (!frame) return;
    const rect = frame.getBoundingClientRect();
    lastBounds.current = `${Math.round(rect.x)}:${Math.round(rect.y)}:${Math.round(rect.width)}:${Math.round(rect.height)}:true`;
    void invoke("browser_open", {
      url: startUrl,
      x: rect.x,
      y: rect.y,
      width: rect.width,
      height: rect.height,
    })
      .then(() => setOpened(true))
      .catch((reason) => setError(String(reason)));

    return () => {
      void invoke("browser_close").catch(() => undefined);
    };
  }, [startUrl]);

  useEffect(() => {
    if (!opened) return;
    void applyBounds(visible);
    const timer = window.setInterval(() => void applyBounds(visible), 350);
    return () => window.clearInterval(timer);
  }, [opened, visible, applyBounds]);

  useEffect(() => {
    if (!opened || !visible) return;
    const timer = window.setInterval(() => {
      void invoke<string>("browser_url")
        .then((url) => {
          if (url && document.activeElement !== inputRef.current) setDraft(url);
        })
        .catch(() => undefined);
    }, 1500);
    return () => window.clearInterval(timer);
  }, [opened, visible]);

  const go = useCallback(async () => {
    setError(null);
    try {
      await invoke("browser_navigate", { url: draft });
      setOpened(true);
    } catch (reason) {
      setError(String(reason));
    }
  }, [draft]);

  const action = useCallback((name: "back" | "forward" | "reload") => {
    void invoke("browser_action", { action: name }).catch((reason) => setError(String(reason)));
  }, []);

  return (
    <div className="flex min-h-0 flex-1 flex-col">
      <div className="flex h-9 shrink-0 items-center gap-1 border-b border-line px-2">
        <button
          type="button"
          onClick={() => action("back")}
          className="focus-ring grid h-6 w-6 place-items-center rounded-lg text-faint transition hover:bg-raised hover:text-ink"
          title="Back"
        >
          <ArrowLeft className="h-3.5 w-3.5" />
        </button>
        <button
          type="button"
          onClick={() => action("forward")}
          className="focus-ring grid h-6 w-6 place-items-center rounded-lg text-faint transition hover:bg-raised hover:text-ink"
          title="Forward"
        >
          <ArrowRight className="h-3.5 w-3.5" />
        </button>
        <button
          type="button"
          onClick={() => action("reload")}
          className="focus-ring grid h-6 w-6 place-items-center rounded-lg text-faint transition hover:bg-raised hover:text-ink"
          title="Reload"
        >
          <RotateCw className="h-3.5 w-3.5" />
        </button>

        <form
          className="ml-1 min-w-0 flex-1"
          onSubmit={(event) => {
            event.preventDefault();
            void go();
          }}
        >
          <input
            ref={inputRef}
            value={draft}
            onChange={(event) => setDraft(event.target.value)}
            onFocus={(event) => event.currentTarget.select()}
            spellCheck={false}
            placeholder="Type an address"
            className="h-7 w-full rounded-lg border border-line bg-panel px-2 text-[12px] text-ink outline-none transition placeholder:text-faint focus:border-lineStrong"
          />
        </form>

        <button
          type="button"
          onClick={() => void go()}
          className="focus-ring flex h-6 shrink-0 items-center rounded-lg bg-accent px-2 text-[11px] font-medium text-white transition hover:bg-accentHover"
        >
          Go
        </button>
        <button
          type="button"
          onClick={onClose}
          className="focus-ring grid h-6 w-6 shrink-0 place-items-center rounded-lg text-faint transition hover:bg-raised hover:text-ink"
          title="Close browser"
        >
          <X className="h-3.5 w-3.5" />
        </button>
      </div>

      {error && (
        <div className="shrink-0 border-b border-danger/20 bg-danger/[0.06] px-3 py-1.5 text-[11px] text-danger">
          {error}
        </div>
      )}

      <div ref={frameRef} className="relative min-h-0 flex-1 bg-panel">
        <div className="absolute inset-0 grid place-items-center">
          <span className="max-w-[240px] text-center text-[11px] leading-relaxed text-faint">
            The page loads here. Some sites block embedded browsers.
          </span>
        </div>
      </div>
    </div>
  );
}
