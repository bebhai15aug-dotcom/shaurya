export type ShortcutAction = "palette" | "chats" | "panel" | "terminal";

export interface ShortcutMap {
  palette: string;
  chats: string;
  panel: string;
  terminal: string;
}

export const SHORTCUT_DEFAULTS: ShortcutMap = {
  palette: "meta+k",
  chats: "meta+b",
  panel: "meta+alt+b",
  terminal: "ctrl+`",
};

export const SHORTCUT_LABELS: { id: ShortcutAction; label: string; hint: string }[] = [
  { id: "palette", label: "Search chats and files", hint: "Opens the command palette" },
  { id: "chats", label: "Chats panel", hint: "Shows or hides the left sidebar" },
  { id: "panel", label: "Right panel", hint: "Shows or hides the panel" },
  { id: "terminal", label: "Terminal", hint: "Opens the Terminal tab in the panel" },
];

const STORAGE_KEY = "shaurya.shortcuts.v1";
export const SHORTCUT_EVENT = "shaurya:shortcuts";

export function loadShortcuts(): ShortcutMap {
  try {
    const raw = window.localStorage.getItem(STORAGE_KEY);
    if (!raw) return { ...SHORTCUT_DEFAULTS };
    const value = JSON.parse(raw) as Partial<ShortcutMap>;
    return { ...SHORTCUT_DEFAULTS, ...value };
  } catch {
    return { ...SHORTCUT_DEFAULTS };
  }
}

export function saveShortcuts(map: ShortcutMap): void {
  try {
    window.localStorage.setItem(STORAGE_KEY, JSON.stringify(map));
  } catch {
    // A blocked store only costs the custom keys.
  }
  window.dispatchEvent(new Event(SHORTCUT_EVENT));
}

/// The key name for a combo. `code` is used for letters and digits so Option
/// on macOS, which changes `key` to a symbol, still matches.
export function keyName(event: KeyboardEvent): string {
  const code = event.code ?? "";
  if (code.startsWith("Key")) return code.slice(3).toLowerCase();
  if (code.startsWith("Digit")) return code.slice(5);
  const named: Record<string, string> = {
    Backquote: "`",
    Minus: "-",
    Equal: "=",
    BracketLeft: "[",
    BracketRight: "]",
    Backslash: "\\",
    Semicolon: ";",
    Quote: "'",
    Comma: ",",
    Period: ".",
    Slash: "/",
    Space: "space",
    Enter: "enter",
    Escape: "escape",
    Tab: "tab",
    ArrowUp: "up",
    ArrowDown: "down",
    ArrowLeft: "left",
    ArrowRight: "right",
  };
  if (named[code]) return named[code];
  return event.key.toLowerCase();
}

/// Build the stored combo for a key press, or "" when only modifiers are down.
export function comboFromEvent(event: KeyboardEvent): string {
  const key = keyName(event);
  if (!key || ["control", "alt", "meta", "shift"].includes(key)) return "";
  const parts: string[] = [];
  if (event.ctrlKey) parts.push("ctrl");
  if (event.altKey) parts.push("alt");
  if (event.metaKey) parts.push("meta");
  if (event.shiftKey) parts.push("shift");
  parts.push(key);
  return parts.join("+");
}

export function shortcutMatches(event: KeyboardEvent, combo: string): boolean {
  if (!combo) return false;
  const pressed = comboFromEvent(event);
  return pressed !== "" && pressed === combo;
}

const GLYPHS: Record<string, string> = {
  meta: "⌘",
  ctrl: "⌃",
  alt: "⌥",
  shift: "⇧",
};

/// "meta+alt+b" becomes "⌘⌥B" for the interface.
export function describeShortcut(combo: string): string {
  if (!combo) return "None";
  return combo
    .split("+")
    .map((part) => {
      if (GLYPHS[part]) return GLYPHS[part];
      if (part === "space") return "Space";
      if (part === "up") return "↑";
      if (part === "down") return "↓";
      if (part === "left") return "←";
      if (part === "right") return "→";
      if (part.length === 1) return part.toUpperCase();
      return part.charAt(0).toUpperCase() + part.slice(1);
    })
    .join("");
}
