"use client";
import { useEffect, useState } from "react";
import { usd } from "./ShowMath";

interface Stats { totals: { markets: number; trades: number; volume: number } }
interface MarketData { touch: Record<string, { freq: number; hits: number; windows: number }>; lookbackDays: number }

/** A few live numbers for the landing page. Everything comes from the chain or CoinGecko, never typed in. */
export function LiveNumbers() {
  const [stats, setStats] = useState<Stats | null>(null);
  const [md, setMd] = useState<MarketData | null>(null);
  useEffect(() => {
    fetch("/api/stats").then((r) => (r.ok ? r.json() : null)).then(setStats).catch(() => {});
    fetch("/api/market-data").then((r) => (r.ok ? r.json() : null)).then(setMd).catch(() => {});
  }, []);

  const five = md?.touch["5"];
  const items = [
    { big: five ? `1 in ${Math.round(1 / five.freq)}` : "…", label: `days SOL fell 5% within 24 hours (last ${md?.lookbackDays ?? 365} days)`, note: "Data by CoinGecko API", color: "bg-rose" },
    { big: stats ? String(stats.totals.markets) : "…", label: "crash markets opened on-chain so far", note: "read from Solana", color: "bg-sun" },
    { big: stats ? String(stats.totals.trades) : "…", label: "trades, including our own tests", note: "read from Solana", color: "bg-sky" },
    { big: stats ? usd(stats.totals.volume) : "…", label: "traded, in test USDC", note: "read from Solana", color: "bg-mint" },
  ];
  return (
    <section className="grid gap-5 sm:grid-cols-2 lg:grid-cols-4" aria-label="Live numbers">
      {items.map((i) => (
        <div key={i.label} className="card">
          <p className={`inline-block rounded-md border-2 border-ink px-2 font-display text-3xl font-extrabold ${i.color}`}>{i.big}</p>
          <p className="mt-3 text-sm">{i.label}</p>
          <p className="mt-1 text-xs text-faint">{i.note}</p>
        </div>
      ))}
    </section>
  );
}
