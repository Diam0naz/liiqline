"use client";
import { friendlyError } from "@/lib/errors";
import { useEffect, useState } from "react";
import type { Side } from "@liqline/core";
import type { PerpAsset } from "@liqline/data";
import { usd } from "./ShowMath";

export interface PositionInput {
  /** The perp's asset; SOL when missing. */
  asset?: PerpAsset;
  side: Side;
  size: number;
  entry: number;
  collateral: number;
  /** Maintenance margin, only used for our own estimate. */
  margin: number;
  source: "manual" | "jupiter" | "demo";
  venueLiquidationPrice?: number;
  venueMark?: number;
  loadedAt?: number;
}

interface JupiterPosition { side: Side; size: number; entry: number; collateral: number; venueLiquidationPrice: number; mark: number; leverage: number }

/** The demo trade's size per asset: a 10× long of roughly the same few hundred dollars on each. */
const DEMO_SIZE: Record<PerpAsset, number> = { SOL: 10, BTC: 0.01, ETH: 0.25 };
/** Sizes print with enough decimals for the asset: 0.0123 BTC, 12.345 SOL. */
export const sizeText = (asset: PerpAsset, size: number) => size.toFixed(asset === "SOL" ? 3 : 4);

/** Manual entry always works; Jupiter Perps loads a real mainnet position by wallet address (read-only). */
export function PositionPanel({ asset, value, onChange, defaultWallet, mark }: { asset: PerpAsset; value: PositionInput | null; onChange(p: PositionInput): void; defaultWallet?: string; mark?: number }) {
  const [form, setForm] = useState({ side: "long" as Side, size: "10", entry: "", collateral: "", margin: "1" });
  const [wallet, setWallet] = useState(defaultWallet ?? "");
  const [found, setFound] = useState<JupiterPosition[] | null>(null);
  const [status, setStatus] = useState<string | null>(null);
  // Keep the boxes in step when the position is set from elsewhere (the assistant).
  useEffect(() => {
    if (value?.source === "manual" || value?.source === "demo") setForm({ side: value.side, size: String(value.size), entry: String(value.entry), collateral: String(value.collateral), margin: String(Math.round(value.margin * 10000) / 100) });
  }, [value]);

  const useManual = () => {
    const p = { asset, side: form.side, size: Number(form.size), entry: Number(form.entry), collateral: Number(form.collateral), margin: Number(form.margin) / 100 };
    if (!(p.size > 0 && p.entry > 0 && p.collateral > 0) || !(p.margin >= 0 && p.margin < 1)) return setStatus("Enter a size, entry price and collateral above zero, and a margin under 100%.");
    setStatus(null);
    onChange({ ...p, source: "manual" });
  };

  const loadJupiter = async (address = wallet) => {
    setStatus("Loading from Jupiter Perps…");
    setFound(null);
    let res: Response, body: { positions?: JupiterPosition[]; others?: string[]; error?: string; at?: number };
    try {
      res = await fetch(`/api/jupiter?asset=${asset}&wallet=${encodeURIComponent(address.trim())}`);
      body = (await res.json()) as typeof body;
    } catch (e) { return setStatus(friendlyError(e)); }
    if (!res.ok || !body.positions) return setStatus(friendlyError(body.error ?? "Couldn't load positions from Jupiter Perps"));
    const others = body.others?.length ? ` It also has ${body.others.length} ${[...new Set(body.others)].join(" and ")} position${body.others.length > 1 ? "s" : ""}: pick that asset above to see ${body.others.length > 1 ? "them" : "it"}.` : "";
    if (body.positions.length === 0) return setStatus(`No open ${asset} positions on Jupiter Perps for this wallet.${others}`);
    setStatus(others ? others.trim().replace(/^It/, "This wallet") : null);
    setFound(body.positions);
    if (body.positions.length === 1) pick(body.positions[0]!, body.at);
  };

  // Arriving from the checkup page with ?wallet=…: load that wallet's positions, again whenever the asset changes.
  useEffect(() => {
    const w = new URLSearchParams(window.location.search).get("wallet");
    if (w) { setWallet(w); void loadJupiter(w); }
  }, [asset]); // eslint-disable-line react-hooks/exhaustive-deps
  // A different asset: forget the positions listed for the last one.
  useEffect(() => { setFound(null); setStatus(null); setForm((f) => (f.size === String(DEMO_SIZE[asset]) ? f : { ...f, size: String(DEMO_SIZE[asset]), entry: "", collateral: "" })); }, [asset]);

  const pick = (p: JupiterPosition, at?: number) =>
    onChange({ asset, side: p.side, size: p.size, entry: p.entry, collateral: p.collateral, margin: Number(form.margin) / 100, source: "jupiter", venueLiquidationPrice: p.venueLiquidationPrice, venueMark: p.mark, loadedAt: at ?? Date.now() });

  const set = (k: keyof typeof form) => (e: { target: { value: string } }) => setForm({ ...form, [k]: e.target.value });

  return (
    <section className="card space-y-4">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <h2 className="text-2xl">1. Your {asset} perp position</h2>
        {/* A sample trade so anyone can try the app without a real position. Labelled as a demo everywhere it shows. */}
        <button className="btn-ghost bg-sun" disabled={!mark} onClick={() => {
          const entry = Math.round(mark! * 100) / 100;
          const size = DEMO_SIZE[asset];
          onChange({ asset, side: "long", size, entry, collateral: Math.round(entry * size * 0.1 * 100) / 100, margin: 0.01, source: "demo" });
          setStatus(null);
        }}>
          Try a demo position
        </button>
      </div>

      <div className="space-y-2">
        <p className="label">Load from Jupiter Perps (mainnet, read-only)</p>
        <div className="flex gap-2">
          <input className="input" placeholder="Wallet address" value={wallet} onChange={(e) => setWallet(e.target.value)} />
          <button className="btn-ghost shrink-0" onClick={() => void loadJupiter()} disabled={!wallet.trim()}>Load</button>
        </div>
        {found && found.length > 1 && (
          <div className="flex flex-wrap gap-2">
            {found.map((p, i) => (
              <button key={i} className="btn-ghost" onClick={() => pick(p)}>{p.side} {sizeText(asset, p.size)} {asset} @ {usd(p.entry)}</button>
            ))}
          </div>
        )}
      </div>

      <div className="space-y-2">
        <p className="label">Or enter it by hand</p>
        <div className="grid grid-cols-2 gap-2 sm:grid-cols-5">
          <label className="space-y-1"><span className="label">Side</span>
            <select className="input w-full" value={form.side} onChange={set("side")}>
              <option value="long">Long</option>
              <option value="short">Short</option>
            </select>
          </label>
          <label className="space-y-1"><span className="label">Size ({asset})</span>
            <input className="input w-full" inputMode="decimal" placeholder={`Size (${asset})`} value={form.size} onChange={set("size")} /></label>
          <label className="space-y-1"><span className="label">Entry price ($)</span>
            <input className="input w-full" inputMode="decimal" placeholder="Entry ($)" value={form.entry} onChange={set("entry")} /></label>
          <label className="space-y-1"><span className="label">Collateral ($)</span>
            <input className="input w-full" inputMode="decimal" placeholder="Collateral ($)" value={form.collateral} onChange={set("collateral")} /></label>
          <label className="space-y-1"><span className="label">Margin %</span>
            <input className="input w-full" inputMode="decimal" placeholder="Margin %" value={form.margin} onChange={set("margin")} title="Maintenance margin: check your venue. Only used for the estimate." /></label>
        </div>
        <button className="btn-ghost" onClick={useManual}>Use this position</button>
        <p className="text-xs text-faint">Margin % is the maintenance margin. Check your venue: it is only used when the venue's own liquidation price is not available.</p>
      </div>

      {status && <p className="text-sm text-amber-dark">{status}</p>}
      {value && (
        <p className="text-sm text-muted">
          Using: <span className="text-ink">{value.side} {sizeText(asset, value.size)} {asset} @ {usd(value.entry)}, collateral {usd(value.collateral)}</span>{" "}
          ({value.source === "jupiter" ? "Jupiter Perps" : value.source === "demo" ? "demo position: a sample 10× long at today’s price, not a real trade" : "entered by hand"})
        </p>
      )}
    </section>
  );
}
