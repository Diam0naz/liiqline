"use client";
/** Position checkup: paste any wallet address, no connection or signature needed. */
import Link from "next/link";
import { useState } from "react";
import { friendlyError } from "@/lib/errors";
import { usd } from "@/components/ShowMath";
import { useSigner } from "@/lib/wallet";
import { CrashOdds } from "@/components/CrashOdds";

interface Value { market: string; name: string; strike: number; yesPrice: number; verdict: "cheap" | "fair" | "expensive"; words: string }
interface Checked {
  asset: "SOL" | "BTC" | "ETH"; coverPage: string;
  side: "long" | "short"; size: number; sizeUsd: number; entry: number; mark: number; collateral: number; leverage: number;
  liquidationPrice: number; room: number; dayOdds: { freq: number; low: number; high: number } | null;
  summary: string; coverNote: string;
  cover: { value: Value; shares: number; costUsdc: number | null; paysFirst: boolean } | null;
}
interface Result { at: number; wallet: string; solPrice: number; prices: Partial<Record<string, number>>; positions: Checked[]; sources: string[]; note: string }

const pct = (v: number) => `${(v * 100).toFixed(1)}%`;
const amount = (n: number) => (n >= 1 ? n.toFixed(2) : n.toPrecision(3));
const VERDICT_STYLE = { cheap: "bg-mint", fair: "bg-sky", expensive: "bg-rose" } as const;

export default function Checkup() {
  const { publicKey } = useSigner();
  const [wallet, setWallet] = useState("");
  const [busy, setBusy] = useState(false);
  const [result, setResult] = useState<Result | null>(null);
  const [error, setError] = useState<string | null>(null);

  const run = async (address: string) => {
    setBusy(true); setError(null); setResult(null);
    try {
      const res = await fetch(`/api/checkup?wallet=${encodeURIComponent(address.trim())}`);
      const body = (await res.json().catch(() => ({}))) as Result & { error?: string };
      if (!res.ok) setError(friendlyError(body.error ?? "The checkup failed")); else setResult(body);
    } catch (e) { setError(friendlyError(e)); }
    setBusy(false);
  };

  return (
    <>
      <section className="space-y-2 pt-2">
        <h1 className="text-3xl font-bold">Position checkup</h1>
        <p className="text-muted">Paste any Solana wallet address. Liqline finds its SOL, BTC and ETH perp positions on Jupiter Perps and says, in plain words, how far the price can fall before each one is liquidated, how often it has fallen that far in a day, and what cover on the same asset would cost now. No wallet connection, nothing to sign.</p>
      </section>

      <section className="card space-y-3">
        <form className="flex flex-wrap items-end gap-2" onSubmit={(e) => { e.preventDefault(); if (wallet.trim()) void run(wallet); }}>
          <label className="flex min-w-[18rem] flex-1 flex-col gap-1 text-sm font-semibold">
            Wallet address
            <input className="input font-mono" value={wallet} onChange={(e) => setWallet(e.target.value)} placeholder="e.g. 7xKX…" spellCheck={false} autoComplete="off" />
          </label>
          <button className="btn" disabled={busy || !wallet.trim()}>{busy ? "Checking…" : "Check"}</button>
          {publicKey && <button type="button" className="btn-ghost" disabled={busy} onClick={() => { setWallet(publicKey.toBase58()); void run(publicKey.toBase58()); }}>Check my wallet</button>}
        </form>
        {error && <p className="text-sm text-rose-dark" role="alert">{error}</p>}
      </section>

      {result && (
        <section className="space-y-4" aria-live="polite">
          {result.positions.length === 0 && (
            <div className="card"><p>No open SOL, BTC or ETH perp positions on Jupiter Perps for this wallet. You can still enter a position by hand on the <Link href="/app#position">app page</Link>.</p></div>
          )}
          {result.positions.map((p, i) => (
            <article key={i} className="card space-y-3">
              <header className="flex flex-wrap items-baseline justify-between gap-2">
                <h2 className="text-xl font-bold">{p.side === "long" ? "Long" : "Short"} {amount(p.size)} {p.asset} · {p.leverage.toFixed(1)}x</h2>
                <span className="text-sm text-muted">Entry {usd(p.entry)} · now {usd(p.mark)} · collateral {usd(p.collateral)}</span>
              </header>
              <dl className="grid gap-3 sm:grid-cols-3">
                <div><dt className="label">Liquidation price</dt><dd className="num mt-1 text-lg">{usd(p.liquidationPrice)}</dd><dd className="text-xs text-muted">Jupiter Perps’ own figure</dd></div>
                <div><dt className="label">{p.side === "long" ? "Room before liquidation" : "Rise before liquidation"}</dt><dd className="num mt-1 text-lg">{pct(Math.max(0, p.room))}</dd></div>
                <div><dt className="label">{p.asset} fell that far within a day</dt><dd className="num mt-1 text-lg">{p.dayOdds ? pct(p.dayOdds.freq) : "—"}</dd><dd className="text-xs text-muted">{p.dayOdds ? `of days last year (likely ${pct(p.dayOdds.low)}–${pct(p.dayOdds.high)}) · Data by CoinGecko API` : "Not used for shorts"}</dd></div>
              </dl>
              <p>{p.summary}</p>
              <div className="rounded-lg border-2 border-ink bg-cream p-3 text-sm">
                <p className="label mb-1">Cover</p>
                <p>{p.coverNote}</p>
                {p.cover && (
                  <p className="mt-2 flex flex-wrap items-center gap-2">
                    <span className={`tag ${VERDICT_STYLE[p.cover.value.verdict]}`}>Price {p.cover.value.verdict}</span>
                    {p.asset === "SOL"
                      ? <Link className="btn-ghost" href={`/app?wallet=${encodeURIComponent(result.wallet)}#cover`}>Get cover on the app page</Link>
                      : <Link className="btn-ghost" href={p.coverPage}>Get {p.asset} cover on the Markets page</Link>}
                  </p>
                )}
              </div>
            </article>
          ))}
          <footer className="text-xs text-muted space-y-1">
            <p>Checked {new Date(result.at).toLocaleString()} · {Object.entries(result.prices ?? { SOL: result.solPrice }).map(([k, v]) => `${k} ${usd(v!)}`).join(" · ")}.</p>
            {result.sources.map((s) => <p key={s}>{s}</p>)}
            <p>{result.note} Positions are read from Solana mainnet; cover markets run on devnet for now.</p>
          </footer>
        </section>
      )}

      <CrashOdds />
    </>
  );
}
