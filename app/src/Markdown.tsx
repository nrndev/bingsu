// A tiny Markdown renderer for summaries and answers: headings, bullets, bold and [n] citations.
// Builds React elements (never raw HTML), so model output can't inject markup.
import type { ReactNode } from "react";

function inline(text: string, cite?: (n: number) => ReactNode): ReactNode[] {
  return text.split(/(\*\*[^*]+\*\*|\[\d+\])/).map((part, i) => {
    if (part.startsWith("**") && part.endsWith("**")) return <b key={i}>{part.slice(2, -2)}</b>;
    const m = /^\[(\d+)\]$/.exec(part);
    if (m && cite) return <span key={i}>{cite(Number(m[1]))}</span>;
    return <span key={i}>{part}</span>;
  });
}

export function Markdown({ text, cite }: { text: string; cite?: (n: number) => ReactNode }) {
  const blocks: ReactNode[] = [];
  let list: ReactNode[] = [];
  const flush = () => { if (list.length) { blocks.push(<ul key={`u${blocks.length}`}>{list}</ul>); list = []; } };
  text.split("\n").forEach((raw, i) => {
    const line = raw.trimEnd();
    if (/^#{1,4}\s/.test(line)) { flush(); blocks.push(<h3 key={i}>{inline(line.replace(/^#+\s*/, ""), cite)}</h3>); }
    else if (/^\s*[-*•]\s+/.test(line)) list.push(<li key={i}>{inline(line.replace(/^\s*[-*•]\s+/, ""), cite)}</li>);
    else if (line.trim()) { flush(); blocks.push(<p key={i}>{inline(line, cite)}</p>); }
    else flush();
  });
  flush();
  return <div className="summary">{blocks}</div>;
}
