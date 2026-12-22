import { css } from "@codemirror/lang-css";
import { html } from "@codemirror/lang-html";
import { javascript } from "@codemirror/lang-javascript";
import { json } from "@codemirror/lang-json";
import { markdown } from "@codemirror/lang-markdown";
import { python } from "@codemirror/lang-python";
import { rust } from "@codemirror/lang-rust";
import type { LanguageSupport } from "@codemirror/language";

export function languageFor(path: string): LanguageSupport | null {
  const name = path.split("/").pop()?.toLowerCase() ?? "";
  const extension = name.includes(".") ? name.split(".").pop() ?? "" : "";

  if (["ts", "tsx", "mts", "cts"].includes(extension)) {
    return javascript({ typescript: true, jsx: extension === "tsx" });
  }
  if (extension === "jsx") return javascript({ jsx: true });
  if (["js", "mjs", "cjs"].includes(extension)) return javascript();
  if (["json", "jsonc"].includes(extension)) return json();
  if (["md", "mdx", "markdown"].includes(extension)) return markdown();
  if (["html", "htm", "svg", "vue", "svelte"].includes(extension)) return html();
  if (["css", "scss", "less"].includes(extension)) return css();
  if (extension === "rs") return rust();
  if (["py", "pyi"].includes(extension)) return python();
  return null;
}

export function languageLabel(path: string): string {
  const extension = path.split(".").pop()?.toLowerCase() ?? "";
  const labels: Record<string, string> = {
    ts: "TypeScript",
    tsx: "TSX",
    js: "JavaScript",
    jsx: "JSX",
    json: "JSON",
    md: "Markdown",
    css: "CSS",
    scss: "SCSS",
    html: "HTML",
    rs: "Rust",
    py: "Python",
    toml: "TOML",
    yml: "YAML",
    yaml: "YAML",
    sh: "Shell",
  };
  return labels[extension] ?? (extension ? extension.toUpperCase() : "Text");
}

export function isTextPath(path: string): boolean {
  const blocked = [
    "png",
    "jpg",
    "jpeg",
    "gif",
    "webp",
    "ico",
    "pdf",
    "zip",
    "gz",
    "tar",
    "dmg",
    "woff",
    "woff2",
    "ttf",
    "otf",
    "mp4",
    "mov",
    "mp3",
    "wasm",
  ];
  const extension = path.split(".").pop()?.toLowerCase() ?? "";
  return !blocked.includes(extension);
}
