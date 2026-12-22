import type { ReactNode } from "react";

function inline(text: string, keyPrefix: string): ReactNode[] {
  const nodes: ReactNode[] = [];
  const pattern = /(`[^`]+`|\*\*[^*]+\*\*|\[[^\]]+\]\(https?:\/\/[^)\s]+\))/g;
  let lastIndex = 0;
  let match: RegExpExecArray | null;
  let index = 0;

  while ((match = pattern.exec(text)) !== null) {
    if (match.index > lastIndex) {
      nodes.push(text.slice(lastIndex, match.index));
    }
    const token = match[0];
    const key = `${keyPrefix}-i-${index}`;
    index += 1;
    if (token.startsWith("`")) {
      nodes.push(<code key={key}>{token.slice(1, -1)}</code>);
    } else if (token.startsWith("**")) {
      nodes.push(<strong key={key}>{token.slice(2, -2)}</strong>);
    } else {
      const label = token.slice(1, token.indexOf("]"));
      const url = token.slice(token.indexOf("(") + 1, -1);
      nodes.push(
        <a key={key} href={url} target="_blank" rel="noreferrer">
          {label}
        </a>,
      );
    }
    lastIndex = match.index + token.length;
  }

  if (lastIndex < text.length) {
    nodes.push(text.slice(lastIndex));
  }
  return nodes;
}

export function Markdown({ text }: { text: string }) {
  if (!text) return null;
  const segments = text.split("```");
  const blocks: ReactNode[] = [];

  segments.forEach((segment, segmentIndex) => {
    if (segmentIndex % 2 === 1) {
      const newline = segment.indexOf("\n");
      const code = newline === -1 ? segment : segment.slice(newline + 1);
      blocks.push(
        <pre key={`code-${segmentIndex}`}>
          <code>{code.replace(/\n$/, "")}</code>
        </pre>,
      );
      return;
    }

    const lines = segment.split("\n");
    let paragraph: string[] = [];
    let list: { ordered: boolean; items: string[] } | null = null;
    let blockIndex = 0;

    const flushParagraph = () => {
      if (paragraph.length === 0) return;
      const key = `p-${segmentIndex}-${blockIndex++}`;
      blocks.push(<p key={key}>{inline(paragraph.join(" "), key)}</p>);
      paragraph = [];
    };

    const flushList = () => {
      if (!list) return;
      const key = `l-${segmentIndex}-${blockIndex++}`;
      const content = list.items.map((item, itemIndex) => (
        <li key={`${key}-${itemIndex}`}>{inline(item, `${key}-${itemIndex}`)}</li>
      ));
      blocks.push(
        list.ordered ? <ol key={key}>{content}</ol> : <ul key={key}>{content}</ul>,
      );
      list = null;
    };

    lines.forEach((raw) => {
      const line = raw.replace(/\s+$/, "");
      if (line.trim() === "") {
        flushParagraph();
        flushList();
        return;
      }

      const heading = /^(#{1,3})\s+(.*)$/.exec(line);
      if (heading) {
        flushParagraph();
        flushList();
        const level = heading[1].length;
        const key = `h-${segmentIndex}-${blockIndex++}`;
        const content = inline(heading[2], key);
        if (level === 1) blocks.push(<h1 key={key}>{content}</h1>);
        else if (level === 2) blocks.push(<h2 key={key}>{content}</h2>);
        else blocks.push(<h3 key={key}>{content}</h3>);
        return;
      }

      const unordered = /^\s*[-*]\s+(.*)$/.exec(line);
      const ordered = /^\s*\d+[.)]\s+(.*)$/.exec(line);
      if (unordered || ordered) {
        flushParagraph();
        const isOrdered = Boolean(ordered);
        if (!list || list.ordered !== isOrdered) {
          flushList();
          list = { ordered: isOrdered, items: [] };
        }
        list.items.push((unordered ?? ordered)![1]);
        return;
      }

      flushList();
      paragraph.push(line.trim());
    });

    flushParagraph();
    flushList();
  });

  return <div className="md">{blocks}</div>;
}
