"use client";
import { useEffect, useState } from "react";
import type { Side } from "@liqline/core";
import { usd } from "./ShowMath";

export interface PositionInput {
  side: Side;
  size: number;
  entry: number;
  collateral: number;
  /** Maintenance margin, only used for our own estimate. */
  margin: number;
  source: "manual" | "jupiter";
  venueLiquidationPrice?: number;
  venueMark?: number;
  loadedAt?: number;
}

interface JupiterPosition { side: Side; size: number; entry: number; collateral: number; venueLiquidationPrice: number; mark: number; leverage: number }

/** Manual entry always works; Jupiter Perps loads a real mainnet position by wallet address (read-only). */
export function PositionPanel({ value, onChange, defaultWallet }: { value: PositionInput | null; onChange(p: PositionInput): void; defaultWallet?: string }) {
  const [form, setForm] = useState({ side: "long" as Side, size: "10", entry: "", collateral: "", margin: "1" });
  const [wallet, setWallet] = useState(defaultWallet ?? "");
  const [found, setFound] = useState<JupiterPosition[] | null>(null);
  const [status, setStatus] = useState<string | null>(null);
  // Keep the boxes in step when the position is set from elsewhere (the assistant).
  useEffect(() => {
    if (value?.source === "manual") setForm({ side: value.side, size: String(value.size), entry: String(value.entry), collateral: String(value.collateral), margin: String(Math.round(value.margin * 10000) / 100) });
  }, [value]);

  const useManual = () => {
    const p = { side: form.side, size: Number(form.size), entry: Number(form.entry), collateral: Number(form.collateral), margin: Number(form.margin) / 100 };
    if (!(p.size > 0 && p.entry > 0 && p.collateral > 0) || !(p.margin >= 0 && p.margin < 1)) return setStatus("Enter a size, entry price and collateral above zero, and a margin under 100%.");
    setStatus(null);
    onChange({ ...p, source: "manual" });
  };

  const loadJupiter = async () => {
    setStatus("Loading from Jupiter Perps…");
    setFound(null);
    const res = await fetch(`/api/jupiter?wallet=${encodeURIComponent(wallet.trim())}`);
    const body = (await res.json()) as { positions?: JupiterPosition[]; error?: string; at?: number };
    if (!res.ok || !body.positions) return setStatus(body.error ?? "Jupiter request failed");
    if (body.positions.length === 0) return setStatus("No open SOL positions on Jupiter Perps for this wallet.");
    setStatus(null);
    setFound(body.positions);
    if (body.positions.length === 1) pick(body.positions[0]!, body.at);
  };

  const pick = (p: JupiterPosition, at?: number) =>
    onChange({ side: p.side, size: p.size, entry: p.entry, collateral: p.collateral, margin: Number(form.margin) / 100, source: "jupiter", venueLiquidationPrice: p.venueLiquidationPrice, venueMark: p.mark, loadedAt: at ?? Date.now() });

  const set = (k: keyof typeof form) => (e: { target: { value: string } }) => setForm({ ...form, [k]: e.target.value });

  return (
    <section className="card space-y-4">
      <h2 className="text-2xl">1. Your SOL perp position</h2>

      <div className="space-y-2">
        <p className="label">Load from Jupiter Perps (mainnet, read-only)</p>
        <div className="flex gap-2">
          <input className="input" placeholder="Wallet address" value={wallet} onChange={(e) => setWallet(e.target.value)} />
          <button className="btn-ghost shrink-0" onClick={loadJupiter} disabled={!wallet.trim()}>Load</button>
        </div>
        {found && found.length > 1 && (
          <div className="flex flex-wrap gap-2">
            {found.map((p, i) => (
              <button key={i} className="btn-ghost" onClick={() => pick(p)}>{p.side} {p.size.toFixed(2)} SOL @ {usd(p.entry)}</button>
            ))}
          </div>
        )}
      </div>

      <div className="space-y-2">
        <p className="label">Or enter it by hand</p>
        <div className="grid grid-cols-2 gap-2 sm:grid-cols-5">
          <select className="input" value={form.side} onChange={set("side")}>
            <option value="long">Long</option>
            <option value="short">Short</option>
          </select>
          <input className="input" inputMode="decimal" placeholder="Size (SOL)" value={form.size} onChange={set("size")} />
          <input className="input" inputMode="decimal" placeholder="Entry ($)" value={form.entry} onChange={set("entry")} />
          <input className="input" inputMode="decimal" placeholder="Collateral ($)" value={form.collateral} onChange={set("collateral")} />
          <input className="input" inputMode="decimal" placeholder="Margin %" value={form.margin} onChange={set("margin")} title="Maintenance margin: check your venue. Only used for the estimate." />
        </div>
        <button className="btn-ghost" onClick={useManual}>Use this position</button>
        <p className="text-xs text-faint">Margin % is the maintenance margin. Check your venue: it is only used when the venue's own liquidation price is not available.</p>
      </div>

      {status && <p className="text-sm text-amber-dark">{status}</p>}
      {value && (
        <p className="text-sm text-muted">
          Using: <span className="text-ink">{value.side} {value.size.toFixed(3)} SOL @ {usd(value.entry)}, collateral {usd(value.collateral)}</span>{" "}
          ({value.source === "jupiter" ? "Jupiter Perps" : "entered by hand"})
        </p>
      )}
    </section>
  );
}
