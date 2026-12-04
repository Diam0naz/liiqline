import fs from "node:fs";
import path from "node:path";
import type { Metadata } from "next";
import { Markdown } from "@/components/Markdown";

export const metadata: Metadata = { title: "Privacy · Liqline" };

// One source of truth: docs/PRIVACY.md in the repo, read when the site is built.
const text = fs.readFileSync(path.join(process.cwd(), "..", "docs", "PRIVACY.md"), "utf8");

export default function Privacy() {
  return (
    <article className="card mx-auto max-w-3xl text-[15px] leading-relaxed">
      <Markdown text={text} />
    </article>
  );
}
