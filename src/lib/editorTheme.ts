import { HighlightStyle, syntaxHighlighting } from "@codemirror/language";
import { EditorView } from "@codemirror/view";
import { tags as t } from "@lezer/highlight";

const lightHighlight = HighlightStyle.define([
  { tag: [t.comment, t.lineComment, t.blockComment], color: "#8a8f88", fontStyle: "italic" },
  { tag: [t.keyword, t.controlKeyword, t.moduleKeyword, t.operatorKeyword], color: "#9b4d8f" },
  { tag: [t.string, t.special(t.string), t.regexp], color: "#3f7a2e" },
  { tag: [t.number, t.bool, t.null, t.atom], color: "#b0641e" },
  { tag: [t.function(t.variableName), t.function(t.propertyName)], color: "#2f5f9e" },
  { tag: [t.typeName, t.className, t.namespace], color: "#7a5a17" },
  { tag: [t.variableName, t.propertyName, t.attributeName], color: "#252725" },
  { tag: [t.operator, t.punctuation, t.bracket], color: "#6c6f6c" },
  { tag: [t.tagName], color: "#2f6f8f" },
  { tag: [t.heading], color: "#252725", fontWeight: "600" },
  { tag: [t.link, t.url], color: "#4c7a30", textDecoration: "underline" },
  { tag: [t.invalid], color: "#c03a3a" },
]);

const lightTheme = EditorView.theme(
  {
    "&": {
      backgroundColor: "#ffffff",
      color: "#252725",
      fontSize: "12px",
    },
    ".cm-content": {
      caretColor: "#6da34d",
    },
    ".cm-cursor, .cm-dropCursor": {
      borderLeftColor: "#6da34d",
    },
    "&.cm-focused .cm-selectionBackground, .cm-selectionBackground, ::selection": {
      backgroundColor: "rgba(109, 163, 77, 0.2)",
    },
    ".cm-gutters": {
      backgroundColor: "#ffffff",
      color: "#8a8f88",
      border: "none",
      borderRight: "1px solid #e5e5e2",
    },
    ".cm-activeLine": {
      backgroundColor: "#f5f5f3",
    },
    ".cm-activeLineGutter": {
      backgroundColor: "#f5f5f3",
    },
  },
  { dark: false },
);

export const shauryaEditorTheme = [lightTheme, syntaxHighlighting(lightHighlight)];
