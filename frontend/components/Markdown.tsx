import { Fragment, type ReactNode } from "react";

/**
 * Just enough markdown for our docs and the assistant's replies: headings, paragraphs, bullet and
 * numbered lists, **bold**, `code` and [links](url). Ported from Rift's agent screen.
 */
export function Markdown({ text }: { text: string }) {
  const inline = (s: string): ReactNode[] =>
    s.split(/(\*\*[^*]+\*\*|`[^`]+`|\[[^\]]+\]\([^)\s]+\))/g).map((part, i) => {
      if (part.startsWith("**") && part.endsWith("**")) return <strong key={i}>{part.slice(2, -2)}</strong>;
      if (part.startsWith("`") && part.endsWith("`")) return <code key={i} className="font-mono text-[0.9em]">{part.slice(1, -1)}</code>;
      const link = /^\[([^\]]+)\]\(([^)\s]+)\)$/.exec(part);
      if (link) {
        const href = link[2]!;
        const safe = /^(https?:\/\/|\/|#|mailto:)/.test(href) ? href : "#";
        const external = safe.startsWith("http");
        return <a key={i} href={safe} {...(external ? { target: "_blank", rel: "noreferrer" } : {})}>{link[1]}</a>;
      }
      return <Fragment key={i}>{part}</Fragment>;
    });

  const blocks = text.trim().split(/\n{2,}/);
  return (
    <div className="space-y-3">
      {blocks.map((b, i) => {
        const heading = /^(#{1,4})\s+(.*)$/.exec(b);
        if (heading && !b.includes("\n")) {
          const level = heading[1]!.length;
          const cls = level === 1 ? "text-4xl" : level === 2 ? "pt-4 text-2xl" : "pt-2 text-lg";
          const Tag = (level === 1 ? "h1" : level === 2 ? "h2" : "h3") as "h1" | "h2" | "h3";
          return <Tag key={i} className={cls}>{inline(heading[2]!)}</Tag>;
        }
        const rows = b.split("\n");
        if (rows.every((r) => /^\s*([-*•]|\d+[.)])\s+/.test(r))) {
          const ordered = /^\s*\d/.test(rows[0]!);
          const items = rows.map((r) => r.replace(/^\s*([-*•]|\d+[.)])\s+/, ""));
          return ordered ? (
            <ol key={i} className="list-decimal space-y-1 pl-5">{items.map((it, j) => <li key={j}>{inline(it)}</li>)}</ol>
          ) : (
            <ul key={i} className="squares space-y-1.5">{items.map((it, j) => <li key={j}>{inline(it)}</li>)}</ul>
          );
        }
        return <p key={i} className="whitespace-pre-wrap">{inline(b.replace(/^#+\s*/gm, ""))}</p>;
      })}
    </div>
  );
}
