"use client";
import { friendlyError } from "@/lib/errors";
import { useEffect, useMemo, useState } from "react";
import { OUR_WALLETS } from "@/lib/config";
import { pct, usd } from "@/components/ShowMath";

interface Trade { signer: string; volume: number; fee: number; time: number; signature: string }
interface StatsMarket { market: string; name: string; strike: number; startTs: number; endTs: number; touched: boolean; resolved: boolean; winningSide: number; startBps: number | null; trades: Trade[] }
interface Stats { at: number; cluster: string; markets: StatsMarket[]; error?: string }
interface MarketData { touch: Record<string, { freq: number }> }

const DAY = 86_400;
const BAR = "#007a58"; // one hue for every bar chart: passes 3:1 against the cream surface

/** Usage over time, read from the chain. No visitor tracking: only public transactions. */
export default function AnalyticsPage() {
  const [stats, setStats] = useState<Stats | null>(null);
  const [md, setMd] = useState<MarketData | null>(null);
  const [err, setErr] = useState<string | null>(null);
  const [includeOurs, setIncludeOurs] = useState(false);
  const [asTable, setAsTable] = useState(false);

  const load = () => {
    setErr(null);
    fetch("/api/stats").then(async (r) => { const b = (await r.json()) as Stats; if (!r.ok) throw new Error(b.error ?? "stats failed"); setStats(b); }).catch((e) => setErr(friendlyError(e)));
  };
  useEffect(() => {
    load();
    fetch("/api/market-data").then((r) => (r.ok ? r.json() : null)).then(setMd).catch(() => {});
  }, []);

  const view = useMemo(() => {
    if (!stats) return null;
    const ours = new Set(OUR_WALLETS);
    const trades = stats.markets.flatMap((m) => m.trades).filter((t) => includeOurs || !ours.has(t.signer));
    const volume = trades.reduce((s, t) => s + t.volume, 0);
    const fees = trades.reduce((s, t) => s + t.fee, 0);
    const wallets = new Set(trades.map((t) => t.signer));
    // Daily series over the last 14 UTC days, including empty days.
    const today = Math.floor(Date.now() / 1000 / DAY);
    const days = Array.from({ length: 14 }, (_, i) => today - 13 + i).map((d) => {
      const inDay = trades.filter((t) => Math.floor(t.time / DAY) === d);
      return { day: new Date(d * DAY * 1000).toISOString().slice(5, 10), volume: inDay.reduce((s, t) => s + t.volume, 0), trades: inDay.length };
    });
    // Daily markets only: the test markets use made-up strikes and would mislead.
    const daily = stats.markets.filter((m) => m.name.startsWith("SOL -"));
    const settled = daily.filter((m) => m.resolved);
    const yes = settled.filter((m) => m.winningSide === 1).length;
    return { trades, volume, fees, wallets: wallets.size, days, daily, settled, yes, no: settled.length - yes };
  }, [stats, includeOurs]);

  return (
    <div className="space-y-6">
      <section className="flex flex-wrap items-end justify-between gap-3">
        <div>
          <h1 className="text-3xl sm:text-4xl">Analytics</h1>
          <p className="max-w-2xl text-muted">How Liqline is used, read from public Solana transactions. We don’t track visitors.</p>
        </div>
        <label className="flex items-center gap-2 text-sm">
          <input type="checkbox" checked={includeOurs} onChange={(e) => setIncludeOurs(e.target.checked)} className="size-4 accent-[#00c08b]" />
          Include our keeper and test wallets
        </label>
      </section>
      {err && (
        <p className="text-sm text-rose-dark">
          Couldn’t load the numbers. {err} <button className="btn-ghost ml-2 text-xs" onClick={load}>Try again</button>
        </p>
      )}
      {!view && !err && <p className="text-sm text-faint">Reading the chain…</p>}

      {view && stats && (
        <>
          <section className="grid gap-4 sm:grid-cols-3 lg:grid-cols-6" aria-label="Totals">
            {[
              ["Markets", String(stats.markets.length), "opened on-chain"],
              ["Trades", String(view.trades.length), includeOurs ? "all wallets" : "excluding ours"],
              ["Wallets", String(view.wallets), "that traded"],
              ["Volume", usd(view.volume), "USDC traded"],
              ["Fees", usd(view.fees), "2% of volume"],
              ["Our share", usd(view.fees / 2), "half the fees"],
            ].map(([label, big, sub]) => (
              <div key={label} className="card p-4">
                <p className="label">{label}</p>
                <p className="num mt-1 text-2xl">{big}</p>
                <p className="text-xs text-faint">{sub}</p>
              </div>
            ))}
          </section>

          <section className="card space-y-4">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <h2 className="text-2xl">Last 14 days</h2>
              <button className="btn-ghost text-xs" onClick={() => setAsTable(!asTable)}>{asTable ? "Show charts" : "Show as table"}</button>
            </div>
            {asTable ? (
              <table className="w-full text-sm">
                <thead><tr className="label text-left"><th className="py-1">Day (UTC)</th><th>Trades</th><th>Volume</th></tr></thead>
                <tbody>{view.days.map((d) => <tr key={d.day} className="border-t-2 border-ink/10"><td className="py-1">{d.day}</td><td className="num">{d.trades}</td><td className="num">{usd(d.volume)}</td></tr>)}</tbody>
              </table>
            ) : (
              <div className="grid gap-6 lg:grid-cols-2">
                <Bars title="Volume per day (USDC)" values={view.days.map((d) => ({ label: d.day, value: d.volume, text: usd(d.volume) }))} />
                <Bars title="Trades per day" values={view.days.map((d) => ({ label: d.day, value: d.trades, text: `${d.trades} trade${d.trades === 1 ? "" : "s"}` }))} />
              </div>
            )}
            <p className="text-xs text-faint">
              Test wallets made with “Try with a test wallet” count as users, including the ones we used to test the app.
            </p>
          </section>

          <section className="grid gap-5 lg:grid-cols-2">
            <div className="card space-y-3">
              <h2 className="text-2xl">How daily markets ended</h2>
              <div className="flex gap-3">
                <div className="flex-1 rounded-lg border-2 border-ink bg-cream p-3"><p className="label">Settled YES (SOL touched)</p><p className="num text-3xl">{view.yes}</p></div>
                <div className="flex-1 rounded-lg border-2 border-ink bg-cream p-3"><p className="label">Settled NO</p><p className="num text-3xl">{view.no}</p></div>
              </div>
              <p className="text-sm text-muted">
                {view.settled.length} daily market{view.settled.length === 1 ? "" : "s"} settled so far.
                {md?.touch["5"] && <> Over the last year SOL touched −5% within a day {pct(md.touch["5"].freq)} of the time (Data by CoinGecko API), so about 1 market in {Math.round(1 / md.touch["5"].freq)} should end YES.</>}
              </p>
            </div>

            <div className="card space-y-3">
              <h2 className="text-2xl">Were the odds fair?</h2>
              <p className="text-sm text-muted">Each daily market opens at the historical touch rate. Compare that with what happened.</p>
              <table className="w-full text-sm">
                <thead><tr className="label text-left"><th className="py-1">Market</th><th>Opening odds</th><th>Result</th></tr></thead>
                <tbody>
                  {view.daily.slice().reverse().map((m) => (
                    <tr key={m.market} className="border-t-2 border-ink/10">
                      <td className="py-1.5 pr-2">{m.name}</td>
                      <td className="num">{m.startBps === null ? "—" : pct(m.startBps / 10_000)}</td>
                      <td>{m.resolved ? (m.winningSide === 1 ? "YES" : "NO") : "open"}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
              <p className="text-xs text-faint">It takes many markets to judge this. With only a few settled, one result says little.</p>
            </div>
          </section>
        </>
      )}
    </div>
  );
}

/** A single-series bar chart: one hue, bars rounded at the top, hover or focus a bar for its value. */
function Bars({ title, values }: { title: string; values: { label: string; value: number; text: string }[] }) {
  const [hover, setHover] = useState<number | null>(null);
  const W = 520, H = 180, pad = { l: 8, r: 8, t: 22, b: 22 };
  const max = Math.max(...values.map((v) => v.value), 0);
  const slot = (W - pad.l - pad.r) / values.length;
  const bw = slot - 2; // 2px gap between bars
  const Y = (v: number) => (max > 0 ? (v / max) * (H - pad.t - pad.b) : 0);
  const shown = hover !== null ? values[hover]! : null;
  return (
    <figure>
      <figcaption className="mb-1 flex justify-between text-sm font-semibold">
        <span>{title}</span>
        <span className="num text-xs font-normal text-muted">{shown ? `${shown.label}: ${shown.text}` : max === 0 ? "no activity yet" : `peak ${values.find((v) => v.value === max)!.text}`}</span>
      </figcaption>
      <svg viewBox={`0 0 ${W} ${H}`} className="w-full rounded-lg border-2 border-ink bg-cream" role="img" aria-label={`${title}, last 14 days`} onMouseLeave={() => setHover(null)}>
        <line x1={pad.l} x2={W - pad.r} y1={H - pad.b} y2={H - pad.b} stroke="#000" strokeWidth={1} opacity={0.3} />
        {values.map((v, i) => {
          const x = pad.l + i * slot + 1, h = Y(v.value), y = H - pad.b - h;
          return (
            <g key={v.label} onMouseEnter={() => setHover(i)} onFocus={() => setHover(i)} onBlur={() => setHover(null)} tabIndex={0} aria-label={`${v.label}: ${v.text}`}>
              {/* Hit target: the whole column, bigger than the bar */}
              <rect x={x - 1} y={pad.t} width={slot} height={H - pad.t - pad.b} fill="transparent" />
              {h > 0 && <path d={`M${x},${H - pad.b} V${y + Math.min(4, h)} Q${x},${y} ${x + Math.min(4, bw / 2)},${y} H${x + bw - Math.min(4, bw / 2)} Q${x + bw},${y} ${x + bw},${y + Math.min(4, h)} V${H - pad.b} Z`} fill={BAR} opacity={hover === null || hover === i ? 1 : 0.45} />}
              {(i === 0 || i === values.length - 1) && <text x={x + bw / 2} y={H - 6} textAnchor="middle" className="fill-[#6f6b66] text-[10px]">{v.label}</text>}
            </g>
          );
        })}
      </svg>
    </figure>
  );
}
