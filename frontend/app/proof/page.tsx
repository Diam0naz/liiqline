"use client";
import { useEffect, useState } from "react";
import { usd } from "@/components/ShowMath";
import { OUR_WALLETS, explorer } from "@/lib/config";
import evidence from "@/lib/evidence.json";

interface Trade { signer: string; volume: number; fee: number; time: number; signature: string }
interface MarketRow {
  market: string; name: string; strike: number; startTs: number; endTs: number; touched: boolean;
  resolved: boolean; winningSide: number; startBps: number | null; touchTx: string | null; resolveTx: string | null; trades: Trade[];
}
interface Stats { at: number; cluster: string; totals: { markets: number; trades: number; wallets: string[]; volume: number; fees: number }; markets: MarketRow[] }

const time = (s: number) => new Date(s * 1000).toISOString().replace("T", " ").slice(0, 16) + " UTC";
const short = (s: string) => `${s.slice(0, 6)}…${s.slice(-4)}`;

export default function Proof() {
  const [stats, setStats] = useState<Stats | null>(null);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    fetch("/api/stats").then(async (r) => {
      const body = (await r.json()) as Stats & { error?: string };
      if (!r.ok) setError(body.error ?? "stats unavailable"); else setStats(body);
    }).catch(() => setError("stats unavailable"));
  }, []);

  const trades = stats?.markets.flatMap((m) => m.trades) ?? [];
  const outside = trades.filter((t) => !OUR_WALLETS.includes(t.signer));
  const outsideWallets = new Set(outside.map((t) => t.signer));

  return (
    <>
      <section className="space-y-2 pt-2">
        <h1 className="text-3xl font-bold">Proof &amp; stats</h1>
        <p className="text-zinc-400">Everything here is read from the chain or links to it. Click any transaction to check it yourself.</p>
      </section>

      <section className="card space-y-3">
        <h2 className="text-lg font-semibold">Usage{stats && <span className="text-sm font-normal text-zinc-500"> · {stats.cluster} · read {time(stats.at / 1000)}</span>}</h2>
        {error && <p className="text-sm text-rose-400">{error}</p>}
        {!stats && !error && <p className="text-sm text-zinc-500">Reading the chain…</p>}
        {stats && (
          <>
            <div className="grid grid-cols-2 gap-3 sm:grid-cols-5">
              <Stat label="Markets" value={String(stats.totals.markets)} />
              <Stat label="Trades" value={String(stats.totals.trades)} />
              <Stat label="Wallets" value={String(stats.totals.wallets.length)} />
              <Stat label="Volume" value={usd(stats.totals.volume)} />
              <Stat label="Fees (2%)" value={usd(stats.totals.fees)} />
            </div>
            <p className="text-sm text-zinc-400">
              Not counting our own keeper and test wallets: <span className="num">{outside.length}</span> trades from <span className="num">{outsideWallets.size}</span> wallets,
              volume <span className="num">{usd(outside.reduce((s, t) => s + t.volume, 0))}</span>.
            </p>
            <p className="text-xs text-zinc-500">Volume = USDC in or out of each pool's vault per swap (buys: vault change ÷ 0.98). Fees = 2% of that, half to PREDICT, half to our program.</p>
          </>
        )}
      </section>

      <section className="card space-y-3">
        <h2 className="text-lg font-semibold">Replay: every market</h2>
        <p className="text-sm text-zinc-400">Rule: YES if anyone proved a signed Pyth SOL/USD price at or below the strike, published between start and end. Otherwise NO. Settled by anyone after the end plus 5 minutes.</p>
        <div className="overflow-x-auto">
          <table className="w-full text-left text-sm">
            <thead className="text-xs text-zinc-500">
              <tr><th className="py-2 pr-3">Market</th><th className="pr-3">Strike</th><th className="pr-3">Window</th><th className="pr-3">Start price</th><th className="pr-3">Trades</th><th className="pr-3">Touch proof</th><th>Result</th></tr>
            </thead>
            <tbody>
              {stats?.markets.slice().reverse().map((m) => (
                <tr key={m.market} className="border-t border-zinc-800 align-top">
                  <td className="py-2 pr-3"><a href={explorer("account", m.market)} target="_blank" rel="noreferrer">{m.name || short(m.market)}</a></td>
                  <td className="num pr-3">{usd(m.strike)}</td>
                  <td className="pr-3 text-xs">{time(m.startTs)}<br />to {time(m.endTs)}</td>
                  <td className="num pr-3">{m.startBps !== null ? `${(m.startBps / 100).toFixed(2)}%` : "—"}</td>
                  <td className="num pr-3">{m.trades.length}</td>
                  <td className="pr-3">{m.touchTx ? <a href={explorer("tx", m.touchTx)} target="_blank" rel="noreferrer">{short(m.touchTx)}</a> : m.touched ? "yes" : "none"}</td>
                  <td>{m.resolved ? (
                    <a href={m.resolveTx ? explorer("tx", m.resolveTx) : explorer("account", m.market)} target="_blank" rel="noreferrer">{m.winningSide === 1 ? "YES" : "NO"}</a>
                  ) : "open"}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      </section>

      <section className="card space-y-3">
        <h2 className="text-lg font-semibold">Test runs on devnet</h2>
        <p className="text-sm text-zinc-400">Each link is a real transaction from our test scripts in the repo. We checked every one on devnet before listing it.</p>
        <ul className="space-y-1 text-sm">
          {evidence.map((e) => (
            <li key={e.signature} className="flex flex-wrap gap-x-3">
              <span className="w-20 text-zinc-500">{e.group}</span>
              <span className="flex-1">{e.label}</span>
              <a href={explorer("tx", e.signature)} target="_blank" rel="noreferrer" className="num">{short(e.signature)}</a>
            </li>
          ))}
        </ul>
        <div className="space-y-1 text-sm">
          <p className="font-semibold">Refused, as they should be</p>
          <p className="text-zinc-400">
            A stranger creating a market · a fake price account · a price from before the start · a price above the strike · settling early ·
            settling during the 5-minute wait · a price from after the end · the keeper picking the result directly · settling twice ·
            sending fees to a stranger.
          </p>
          <p className="text-xs text-zinc-500">Refused transactions never land on-chain, so there is nothing to link. To rerun them, see scripts/touch.ts and scripts/ownership.ts in the repo.</p>
        </div>
      </section>

      <section className="card space-y-2 text-sm text-zinc-400">
        <h2 className="text-lg font-semibold text-zinc-100">What we do not claim</h2>
        <ul className="list-disc space-y-1 pl-5">
          <li>Our bot watches Pyth in hourly runs. A quick drop while no one is watching cannot be proven later, and the market would settle NO.</li>
          <li>The PREDICT program can be upgraded by one key. So can ours, today.</li>
          <li>The starting price uses hourly CoinGecko data, which misses quick drops.</li>
          <li>Winners are paid after the market ends. Before that, Cash out sells YES to the pool.</li>
        </ul>
      </section>
    </>
  );
}

function Stat({ label, value }: { label: string; value: string }) {
  return (
    <div>
      <p className="label">{label}</p>
      <p className="num text-xl">{value}</p>
    </div>
  );
}
