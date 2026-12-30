import { useEffect, useRef } from "react";
import { invoke } from "@tauri-apps/api/core";
import { listen } from "@tauri-apps/api/event";
import { FitAddon } from "@xterm/addon-fit";
import { Terminal } from "@xterm/xterm";
import type { PtyData, PtyExit } from "../types";

interface XTermViewProps {
  id: string;
  cwd: string;
  visible: boolean;
}

function decodeBase64(data: string): Uint8Array {
  const binary = atob(data);
  const bytes = new Uint8Array(binary.length);
  for (let index = 0; index < binary.length; index += 1) {
    bytes[index] = binary.charCodeAt(index);
  }
  return bytes;
}

const THEME = {
  background: "#ffffff",
  foreground: "#252725",
  cursor: "#e8752d",
  cursorAccent: "#ffffff",
  selectionBackground: "rgba(232, 117, 45, 0.22)",
  black: "#252725",
  red: "#c03a3a",
  green: "#3f7a2e",
  yellow: "#b0641e",
  blue: "#2f5f9e",
  magenta: "#9b4d8f",
  cyan: "#2f6f8f",
  white: "#6c6f6c",
  brightBlack: "#8a8f88",
  brightRed: "#d9534f",
  brightGreen: "#4c7a30",
  brightYellow: "#c97a2a",
  brightBlue: "#3d77c2",
  brightMagenta: "#b05aa5",
  brightCyan: "#3a8a8a",
  brightWhite: "#252725",
};

export function XTermView({ id, cwd, visible }: XTermViewProps) {
  const holder = useRef<HTMLDivElement>(null);
  const term = useRef<Terminal | null>(null);
  const fit = useRef<FitAddon | null>(null);

  useEffect(() => {
    if (!holder.current) return;

    const terminal = new Terminal({
      fontFamily: '"DM Mono", "SF Mono", ui-monospace, SFMono-Regular, Menlo, monospace',
      fontSize: 12,
      lineHeight: 1.25,
      cursorBlink: true,
      allowTransparency: false,
      scrollback: 6000,
      theme: THEME,
    });
    const fitAddon = new FitAddon();
    terminal.loadAddon(fitAddon);
    terminal.open(holder.current);
    fitAddon.fit();
    term.current = terminal;
    fit.current = fitAddon;

    const dataListener = listen<PtyData>("pty:data", (event) => {
      if (event.payload.id === id) {
        terminal.write(decodeBase64(event.payload.data));
      }
    });
    const exitListener = listen<PtyExit>("pty:exit", (event) => {
      if (event.payload.id === id) {
        terminal.write(`\r\n\x1b[90m[process exited with code ${event.payload.code}]\x1b[0m\r\n`);
      }
    });

    void invoke("pty_create", {
      id,
      cwd,
      cols: terminal.cols,
      rows: terminal.rows,
    }).catch((error) => {
      terminal.write(`\r\n\x1b[31m${String(error)}\x1b[0m\r\n`);
    });

    const dataSubscription = terminal.onData((data) => {
      void invoke("pty_write", { id, data }).catch(() => undefined);
    });
    const resizeSubscription = terminal.onResize((size) => {
      void invoke("pty_resize", { id, cols: size.cols, rows: size.rows }).catch(
        () => undefined,
      );
    });
    const observer = new ResizeObserver(() => {
      try {
        fitAddon.fit();
      } catch {
        // The panel can be hidden while the observer fires.
      }
    });
    observer.observe(holder.current);

    return () => {
      observer.disconnect();
      dataSubscription.dispose();
      resizeSubscription.dispose();
      terminal.dispose();
      void dataListener.then((unlisten) => unlisten());
      void exitListener.then((unlisten) => unlisten());
      void invoke("pty_kill", { id }).catch(() => undefined);
    };
  }, [id, cwd]);

  useEffect(() => {
    if (!visible) return;
    const frame = requestAnimationFrame(() => {
      try {
        fit.current?.fit();
        term.current?.focus();
      } catch {
        // Ignore a fit before the panel has a size.
      }
    });
    return () => cancelAnimationFrame(frame);
  }, [visible]);

  return <div ref={holder} className="h-full w-full bg-panel px-3 py-1.5" />;
}
