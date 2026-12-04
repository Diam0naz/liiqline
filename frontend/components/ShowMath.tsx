"use client";
import { useState } from "react";

export interface MathInfo {
  formula: string;
  inputs: Record<string, string | number>;
  source: string;
  at?: number | string;
}

/** The "show math" toggle on every number: formula, inputs, source, timestamp. */
export function ShowMath({ info }: { info: MathInfo }) {
  const [open, setOpen] = useState(false);
  return (
    <span className="ml-1 inline-block align-middle">
      <button type="button" onClick={() => setOpen((o) => !o)} className="text-[11px] text-faint underline decoration-dotted hover:text-muted">
        {open ? "hide math" : "show math"}
      </button>
      {open && (
        <span className="mt-1 block rounded-md border-2 border-ink bg-cream p-2 text-left text-xs text-muted">
          <span className="block font-mono text-mint-dark">{info.formula}</span>
          {Object.entries(info.inputs).map(([k, v]) => (
            <span key={k} className="block font-mono">{k} = {typeof v === "number" ? fmt(v) : v}</span>
          ))}
          <span className="mt-1 block text-faint">
            Source: {info.source}
            {info.at !== undefined && <> · {typeof info.at === "number" ? new Date(info.at).toISOString().replace("T", " ").slice(0, 19) + " UTC" : info.at}</>}
          </span>
        </span>
      )}
    </span>
  );
}

export const fmt = (v: number, d = 4) => (Number.isFinite(v) ? Number(v.toFixed(d)).toString() : String(v));
export const usd = (v: number, d = 2) =>
  `${v < 0 ? "-" : ""}$${Math.abs(v).toLocaleString("en-US", { minimumFractionDigits: d, maximumFractionDigits: d })}`;
export const pct = (v: number, d = 1) => `${(v * 100).toFixed(d)}%`;
