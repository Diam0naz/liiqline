"use client";
/** Crash odds for crypto and tokenized stocks, from CoinGecko's hourly history. Information only. */
import { useEffect, useState } from "react";
import { friendlyError } from "@/lib/errors";
import { usd } from "./ShowMath";

interface Asset { id: string; symbol: string; name: string; kind: "crypto" | "stock" }
interface Odds { asset: Asset; dropPct: number; hours: number; freq: number; low: number; high: number; hits: number; windows: number; historyDays: number; lastPrice: number; words: string; source: string; notes: string[] }

const WINDOWS = [[1, "1 hour"], [6, "6 hours"], [24, "1 day"], [72, "3 days"], [168, "1 week"]] as const;
const pct = (v: number) => `${(v * 100).toFixed(1)}%`;

export function CrashOdds() {
  const [assets, setAssets] = useState<Asset[] | null>(null);
  const [asset, setAsset] = useState("solana");
  const [drop, setDrop] = useState("5");
  const [hours, setHours] = useState("24");
  const [busy, setBusy] = useState(false);
  const [odds, setOdds] = useState<Odds | null>(null);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    fetch("/api/odds").then((r) => r.json()).then((b: { assets?: Asset[]; error?: string }) => {
      if (b.assets) setAssets(b.assets); else setError(friendlyError(b.error ?? "Couldn't load the asset list"));
    }).catch((e) => setError(friendlyError(e)));
  }, []);

  const run = async () => {
    setBusy(true); setError(null); setOdds(null);
    try {
      const r = await fetch(`/api/odds?asset=${encodeURIComponent(asset)}&drop=${encodeURIComponent(drop)}&hours=${encodeURIComponent(hours)}`);
      const b = (await r.json().catch(() => ({}))) as Odds & { error?: string };
      if (!r.ok) setError(friendlyError(b.error ?? "Couldn't work out the odds")); else setOdds(b);
    } catch (e) { setError(friendlyError(e)); }
    setBusy(false);
  };

  const group = (kind: Asset["kind"]) => assets?.filter((a) => a.kind === kind).map((a) => <option key={a.id} value={a.id}>{a.symbol} · {a.name}</option>);

  return (
    <section className="card space-y-3" aria-labelledby="odds-title">
      <h2 id="odds-title" className="text-2xl">Crash odds for crypto and stocks</h2>
      <p className="text-sm text-muted">How often did an asset fall this far, this fast, over the last year? From CoinGecko&apos;s hourly prices for crypto and for tokenized stocks on Solana. Information only, except for SOL, BTC and ETH: Liqline runs cover markets on those, on the app page.</p>
      <form className="flex flex-wrap items-end gap-2" onSubmit={(e) => { e.preventDefault(); void run(); }}>
        <label className="flex flex-col gap-1 text-sm font-semibold">Asset
          <select className="input min-w-[14rem]" value={asset} onChange={(e) => setAsset(e.target.value)} disabled={!assets}>
            {!assets && <option>Loading…</option>}
            {assets && <optgroup label="Crypto">{group("crypto")}</optgroup>}
            {assets && <optgroup label="Tokenized stocks">{group("stock")}</optgroup>}
          </select>
        </label>
        <label className="flex flex-col gap-1 text-sm font-semibold">Fall (%)
          <input className="input w-24" inputMode="decimal" value={drop} onChange={(e) => setDrop(e.target.value)} />
        </label>
        <label className="flex flex-col gap-1 text-sm font-semibold">Within
          <select className="input" value={hours} onChange={(e) => setHours(e.target.value)}>
            {WINDOWS.map(([h, l]) => <option key={h} value={h}>{l}</option>)}
          </select>
        </label>
        <button className="btn" disabled={busy || !assets}>{busy ? "Counting…" : "Show the odds"}</button>
      </form>
      {error && <p className="text-sm text-rose-dark" role="alert">{error}</p>}
      {odds && (
        <div className="space-y-2" aria-live="polite">
          <dl className="grid gap-3 sm:grid-cols-3">
            <div><dt className="label">{odds.asset.symbol} fell {odds.dropPct}% within {WINDOWS.find(([h]) => h === odds.hours)?.[1] ?? `${odds.hours} hours`}</dt><dd className="num mt-1 text-2xl">{odds.hits === 0 ? "never" : pct(odds.freq)}</dd><dd className="text-xs text-muted">likely {pct(odds.low)}–{pct(odds.high)}</dd></div>
            <div><dt className="label">Windows counted</dt><dd className="num mt-1 text-lg">{odds.windows.toLocaleString()}</dd><dd className="text-xs text-muted">{odds.hits.toLocaleString()} reached the fall</dd></div>
            <div><dt className="label">Last price</dt><dd className="num mt-1 text-lg">{usd(odds.lastPrice)}</dd><dd className="text-xs text-muted">{odds.historyDays} days of hourly history</dd></div>
          </dl>
          <p>{odds.words}</p>
          <p className="text-xs text-muted">{odds.source}. {odds.notes.join(" ")}</p>
        </div>
      )}
    </section>
  );
}
