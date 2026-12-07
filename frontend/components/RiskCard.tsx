"use client";
import { useState } from "react";
import { liquidationDistance, liquidationPrice, shock } from "@liqline/core";
import type { Mark } from "@/lib/mark";
import type { PositionInput } from "./PositionPanel";
import { ShowMath, pct, usd } from "./ShowMath";

export interface FundingData { venues: { market: string; symbol: string; rate: number }[]; median: number | null }

/** Liquidation price and distance, shock simulator, and venue funding as CoinGecko reports it. */
export function RiskCard({ p, asset, mark: m, funding, fundingAt }: { p: PositionInput; asset: string; mark: Mark; funding: FundingData | null; fundingAt?: number }) {
  const [move, setMove] = useState(-10);
  const mark = m.price;
  const est = liquidationPrice(p, p.margin);
  const liq = p.venueLiquidationPrice ?? est;
  const liqLabel = p.venueLiquidationPrice !== undefined ? "venue (Jupiter Perps)" : "estimated (isolated approx.)";
  const s = shock(p, mark, move / 100, p.margin);
  const pythAt = m.at;

  return (
    <section className="card space-y-5">
      <h2 className="text-2xl">2. Your risk</h2>
      {m.note && <p className="text-sm text-amber-dark">{m.note}</p>}
      <div className="grid gap-4 sm:grid-cols-3">
        <div>
          <p className="label">{asset} price</p>
          <p className="num text-2xl">{usd(mark)}</p>
          <ShowMath info={m.pyth
            ? { formula: "price × 10^exponent", inputs: { price: mark, confidence: `±${(m.conf ?? 0).toFixed(4)}` }, source: m.source, at: pythAt }
            : { formula: "not Pyth: see the note above", inputs: { price: mark }, source: m.source, at: pythAt }} />
        </div>
        <div>
          <p className="label">Liquidation price · {liqLabel}</p>
          <p className="num text-2xl">{liq === null ? "none" : usd(liq)}</p>
          {p.venueLiquidationPrice !== undefined ? (
            <ShowMath info={{ formula: "as reported by Jupiter (includes its fees)", inputs: { "our estimate": est === null ? "none" : usd(est) }, source: "Jupiter Perps API", at: p.loadedAt }} />
          ) : (
            <ShowMath info={{ formula: p.side === "long" ? "(q·E − C) / (q·(1 − m))" : "(q·E + C) / (q·(1 + m))", inputs: { q: p.size, E: p.entry, C: p.collateral, m: p.margin }, source: "your input; fees ignored" }} />
          )}
        </div>
        <div>
          <p className="label">Distance to liquidation</p>
          <p className="num text-2xl">{liq === null ? "—" : `${pct(liquidationDistance(mark, liq))} · ${usd(Math.abs(mark - liq))}`}</p>
          {liq !== null && <ShowMath info={{ formula: "|P − P_liq| / P", inputs: { P: mark, P_liq: liq }, source: `${m.source} and the liquidation price above`, at: pythAt }} />}
        </div>
      </div>

      <div className="space-y-2">
        <div className="flex items-baseline justify-between">
          <p className="label">Shock simulator</p>
          <p className="num text-sm">{asset} {move > 0 ? "+" : ""}{move}% → {usd(s.price)}</p>
        </div>
        <input type="range" min={-30} max={30} value={move} onChange={(e) => setMove(Number(e.target.value))} className="w-full accent-[#00c08b]" />
        <div className="grid grid-cols-3 gap-2 text-sm">
          <p>PnL <span className={`num ${s.pnl < 0 ? "text-rose-dark" : "text-mint-dark"}`}>{usd(s.pnl)}</span></p>
          <p>Equity <span className="num">{usd(s.equity)}</span></p>
          <p>{s.liquidated ? <span className="font-semibold text-rose-dark">Liquidated</span> : <span className="text-mint-dark">Survives</span>}</p>
        </div>
        <ShowMath info={{ formula: "PnL = ±q·(P′ − E); liquidated if C + PnL ≤ m·q·P′ (estimate, isolated margin)", inputs: { "P′": s.price, q: p.size, E: p.entry, C: p.collateral, m: p.margin }, source: `${m.source}, your position` }} />
      </div>

      <div className="space-y-2">
        <p className="label">Funding across {asset} perp venues · Data by CoinGecko API</p>
        {funding?.venues.length ? (
          <>
            <p className="text-sm">
              Median <span className="num">{funding.median === null ? "none" : Number(funding.median.toPrecision(4))}</span> across {funding.venues.length} venues, as CoinGecko reports it.
              <ShowMath info={{ formula: "median of each venue's funding_rate", inputs: Object.fromEntries(funding.venues.map((v) => [`${v.market} ${v.symbol}`, v.rate])), source: "CoinGecko /derivatives", at: fundingAt }} />
            </p>
            <p className="text-xs text-faint">
              CoinGecko gives the rate rounded and without its interval, so we do not turn it into a daily cost. Most of these venues charge every 8 hours, in percent.
              Jupiter Perps has no funding: it charges a borrow fee instead.
            </p>
          </>
        ) : (
          <p className="text-sm text-faint">Funding data unavailable.</p>
        )}
      </div>
    </section>
  );
}
