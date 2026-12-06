"use client";
import { friendlyError } from "@/lib/errors";
import { useCallback, useEffect, useState } from "react";
import { explorer } from "@/lib/config";
import { pct, usd } from "@/components/ShowMath";

type Level = "ok" | "warn" | "bad";
interface MonitorMarket { market: string; name: string; strike: number; startTs: number; endTs: number; touched: boolean; resolved: boolean; winner: "yes" | "no" | null; yesPrice: number | null; pool: number; distance: number }
interface Monitor {
  at: number; chainTime: number; cluster: string;
  pyth: { price: number; conf: number; publishTime: number; age: number };
  coingecko: { price: number; at: number } | null;
  chart: [number, number][] | null;
  markets: MonitorMarket[];
  wallets: { keeper: { address: string; sol: number; usdc: number }; sponsor: { address: string; sol: number } };
  alerts: { level: Level; title: string; detail: string }[];
  error?: string;
}

const LEVEL: Record<Level, { bg: string; label: string }> = {
  bad: { bg: "bg-rose", label: "Act now" },
  warn: { bg: "bg-sun", label: "Watch" },
  ok: { bg: "bg-mint/40", label: "OK" },
};

const left = (s: number) => (s <= 0 ? "ended" : s < 3600 ? `${Math.ceil(s / 60)} min left` : `${Math.floor(s / 3600)} h ${Math.floor((s % 3600) / 60)} min left`);

export default function MonitorPage() {
  const [d, setD] = useState<Monitor | null>(null);
  const [err, setErr] = useState<string | null>(null);
  const [tick, setTick] = useState(0);

  const load = useCallback(async () => {
    try {
      const r = await fetch("/api/monitor");
      const body = (await r.json()) as Monitor;
      if (!r.ok) throw new Error(body.error ?? `monitor ${r.status}`);
      setD(body); setErr(null);
    } catch (e) { setErr(friendlyError(e)); }
  }, []);

  useEffect(() => {
    void load();
    const poll = setInterval(() => { if (!document.hidden) void load(); }, 15_000);
    const clock = setInterval(() => setTick((t) => t + 1), 1000);
    return () => { clearInterval(poll); clearInterval(clock); };
  }, [load]);

  const ago = d ? Math.max(0, Math.round((Date.now() - d.at) / 1000)) : null;
  void tick;
  const live = d?.markets.filter((m) => !m.resolved && m.endTs > d.chainTime) ?? [];
  const counts = d ? (["bad", "warn", "ok"] as Level[]).map((l) => [l, d.alerts.filter((a) => a.level === l).length] as const) : [];

  return (
    <div className="space-y-6">
      <section className="flex flex-wrap items-end justify-between gap-3">
        <div>
          <h1 className="text-3xl sm:text-4xl">Monitor</h1>
          <p className="text-muted">Live health of the SOL price feeds, every crash market, and the bots that run them.</p>
        </div>
        <p className="text-xs text-muted">{ago === null ? "Loading…" : `Updated ${ago}s ago · refreshes every 15s`}</p>
      </section>
      {err && <p className="text-sm text-rose-dark">Could not load the monitor. {err}</p>}

      {d && (
        <>
          {/* Alerts */}
          <section className="card space-y-3" aria-label="Alerts">
            <div className="flex flex-wrap items-center gap-2">
              <h2 className="mr-2 text-2xl">Status</h2>
              {counts.map(([l, n]) => n > 0 && <span key={l} className={`tag ${LEVEL[l].bg}`}>{n} {LEVEL[l].label}</span>)}
            </div>
            <ul className="grid gap-2 sm:grid-cols-2">
              {[...d.alerts].sort((a, b) => rank(a.level) - rank(b.level)).map((a, i) => (
                <li key={i} className={`rounded-lg border-2 border-ink p-3 ${LEVEL[a.level].bg}`}>
                  <p className="text-sm font-bold">{a.title}</p>
                  <p className="text-xs">{a.detail}</p>
                </li>
              ))}
            </ul>
          </section>

          {/* Price */}
          <section className="card space-y-4" aria-label="SOL price">
            <h2 className="text-2xl">SOL price</h2>
            <div className="grid gap-4 sm:grid-cols-3">
              <div>
                <p className="label">Pyth (settles the markets)</p>
                <p className="num text-3xl">{usd(d.pyth.price)}</p>
                <p className="text-xs text-muted">±{d.pyth.conf.toFixed(3)} · {d.pyth.age}s old</p>
              </div>
              <div>
                <p className="label">CoinGecko · Data by CoinGecko API</p>
                <p className="num text-3xl">{d.coingecko ? usd(d.coingecko.price) : "—"}</p>
                <p className="text-xs text-muted">{d.coingecko ? `as of ${new Date(d.coingecko.at).toISOString().slice(11, 16)} UTC` : "unavailable"}</p>
              </div>
              <div>
                <p className="label">Nearest open strike</p>
                {live.length ? (() => {
                  const n = [...live].sort((a, b) => a.distance - b.distance)[0]!;
                  return <><p className="num text-3xl">{usd(n.strike)}</p><p className="text-xs text-muted">{n.touched ? "already touched" : `SOL is ${pct(n.distance, 2)} above it`}</p></>;
                })() : <p className="text-sm text-muted">No open market right now.</p>}
              </div>
            </div>
            {d.chart && d.chart.length > 1 && <PriceChart points={d.chart} strikes={live.map((m) => m.strike)} pyth={d.pyth.price} />}
          </section>

          {/* Markets */}
          <section className="card space-y-3 overflow-x-auto" aria-label="Markets">
            <h2 className="text-2xl">Markets</h2>
            <table className="w-full min-w-[640px] text-sm">
              <thead><tr className="label text-left">
                <th className="py-1 pr-3">Market</th><th className="pr-3">Strike</th><th className="pr-3">SOL above strike</th><th className="pr-3">YES price</th><th className="pr-3">Pool</th><th>Status</th>
              </tr></thead>
              <tbody>
                {d.markets.slice(0, 12).map((m) => (
                  <tr key={m.market} className="border-t-2 border-ink/10 align-top">
                    <td className="py-2 pr-3"><a href={explorer("account", m.market)} target="_blank" rel="noreferrer">{m.name || m.market.slice(0, 8)}</a></td>
                    <td className="num pr-3">{usd(m.strike)}</td>
                    <td className="num pr-3">{m.resolved ? "—" : pct(m.distance, 2)}</td>
                    <td className="num pr-3">{m.yesPrice === null || m.resolved ? "—" : pct(m.yesPrice)}</td>
                    <td className="num pr-3">{usd(m.pool)}</td>
                    <td>{m.resolved ? <span className={`tag ${m.winner === "yes" ? "bg-rose" : "bg-mint/40"}`}>Settled {m.winner?.toUpperCase()}</span>
                      : m.touched ? <span className="tag bg-rose">Touched</span>
                      : m.endTs > d.chainTime ? <span className="tag bg-sky">{left(m.endTs - d.chainTime)}</span>
                      : <span className="tag bg-sun">Ended, to settle</span>}</td>
                  </tr>
                ))}
              </tbody>
            </table>
            <p className="text-xs text-faint">YES price is the market’s own odds that SOL touches the strike before the end. Pool is the USDC in the market’s vault.</p>
          </section>

          {/* Wallets */}
          <section className="grid gap-5 sm:grid-cols-2" aria-label="Bots">
            <div className="card">
              <h2 className="text-xl">Keeper bot</h2>
              <p className="mt-1 text-sm text-muted">Opens a market each day, watches Pyth for a crash, and settles ended markets.</p>
              <p className="num mt-3 text-lg">{d.wallets.keeper.sol.toFixed(3)} SOL · {usd(d.wallets.keeper.usdc)} USDC</p>
              <a className="text-xs" href={explorer("account", d.wallets.keeper.address)} target="_blank" rel="noreferrer">{d.wallets.keeper.address.slice(0, 6)}… on Solscan</a>
            </div>
            {d.cluster === "devnet" && (
              <div className="card">
                <h2 className="text-xl">Test-wallet sponsor</h2>
                <p className="mt-1 text-sm text-muted">Gives each new test wallet 0.01 SOL so it can pay fees.</p>
                <p className="num mt-3 text-lg">{d.wallets.sponsor.sol.toFixed(3)} SOL</p>
                <a className="text-xs" href={explorer("account", d.wallets.sponsor.address)} target="_blank" rel="noreferrer">{d.wallets.sponsor.address.slice(0, 6)}… on Solscan</a>
              </div>
            )}
          </section>
        </>
      )}
    </div>
  );
}

const rank = (l: Level) => (l === "bad" ? 0 : l === "warn" ? 1 : 2);

/** The last 24 hours of SOL (CoinGecko, hourly) with each open market's strike as a dashed line. */
function PriceChart({ points, strikes, pyth }: { points: [number, number][]; strikes: number[]; pyth: number }) {
  const W = 720, H = 200, pad = { l: 52, r: 70, t: 10, b: 22 };
  const ys = [...points.map((p) => p[1]), ...strikes, pyth];
  const y0 = Math.min(...ys) * 0.995, y1 = Math.max(...ys) * 1.005;
  const t0 = points[0]![0], t1 = points[points.length - 1]![0];
  const X = (t: number) => pad.l + ((t - t0) / (t1 - t0 || 1)) * (W - pad.l - pad.r);
  const Y = (v: number) => H - pad.b - ((v - y0) / (y1 - y0 || 1)) * (H - pad.t - pad.b);
  const path = points.map(([t, v], i) => `${i ? "L" : "M"}${X(t).toFixed(1)},${Y(v).toFixed(1)}`).join("");
  return (
    <figure>
      <svg viewBox={`0 0 ${W} ${H}`} className="w-full rounded-lg border-2 border-ink bg-cream" role="img" aria-label="SOL price over the last 24 hours with open strikes">
        {strikes.map((s) => (
          <g key={s}>
            <line x1={pad.l} x2={W - pad.r} y1={Y(s)} y2={Y(s)} stroke="#c4234b" strokeDasharray="5 4" strokeWidth={2} />
            <text x={W - pad.r + 4} y={Y(s) + 4} className="fill-[#c4234b] text-[11px] font-semibold">strike {usd(s)}</text>
          </g>
        ))}
        <path d={path} fill="none" stroke="#000" strokeWidth={2.5} />
        <text x={pad.l - 6} y={Y(y1) + 10} textAnchor="end" className="fill-[#6f6b66] text-[10px]">{usd(y1)}</text>
        <text x={pad.l - 6} y={Y(y0)} textAnchor="end" className="fill-[#6f6b66] text-[10px]">{usd(y0)}</text>
        <text x={pad.l} y={H - 6} className="fill-[#6f6b66] text-[10px]">24 h ago</text>
        <text x={W - pad.r} y={H - 6} textAnchor="end" className="fill-[#6f6b66] text-[10px]">now</text>
      </svg>
      <figcaption className="mt-1 text-xs text-muted">Hourly SOL price · Data by CoinGecko API. Hourly points can miss quick drops between hours.</figcaption>
    </figure>
  );
}
