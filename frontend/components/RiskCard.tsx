"use client";
import { useState } from "react";
import { liquidationDistance, liquidationPrice, shock } from "@liqline/core";
import type { PythPrice } from "@liqline/markets";
import type { PositionInput } from "./PositionPanel";
import { ShowMath, pct, usd } from "./ShowMath";

export interface FundingData { venues: { market: string; symbol: string; rate: number }[]; median: number | null }

/** Liquidation price and distance, shock simulator, and venue funding as CoinGecko reports it. */
export function RiskCard({ p, pyth, funding, fundingAt }: { p: PositionInput; pyth: PythPrice; funding: FundingData | null; fundingAt?: number }) {
  const [move, setMove] = useState(-10);
  const mark = pyth.price;
  const est = liquidationPrice(p, p.margin);
  const liq = p.venueLiquidationPrice ?? est;
  const liqLabel = p.venueLiquidationPrice !== undefined ? "venue (Jupiter Perps)" : "estimated (isolated approx.)";
  const s = shock(p, mark, move / 100, p.margin);
  const pythAt = pyth.publishTime * 1000;

  return (
    <section className="card space-y-5">
      <h2 className="text-lg font-semibold">2. Your risk</h2>
      <div className="grid gap-4 sm:grid-cols-3">
        <div>
          <p className="label">SOL price</p>
          <p className="num text-2xl">{usd(mark)}</p>
          <ShowMath info={{ formula: "price × 10^exponent", inputs: { price: mark, confidence: `±${pyth.conf.toFixed(4)}` }, source: "Pyth SOL/USD, on-chain account 7UVimf…pjLiE", at: pythAt }} />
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
          {liq !== null && <ShowMath info={{ formula: "|P − P_liq| / P", inputs: { P: mark, P_liq: liq }, source: "Pyth price and the liquidation price above", at: pythAt }} />}
        </div>
      </div>

      <div className="space-y-2">
        <div className="flex items-baseline justify-between">
          <p className="label">Shock simulator</p>
          <p className="num text-sm">SOL {move > 0 ? "+" : ""}{move}% → {usd(s.price)}</p>
        </div>
        <input type="range" min={-30} max={30} value={move} onChange={(e) => setMove(Number(e.target.value))} className="w-full accent-emerald-500" />
        <div className="grid grid-cols-3 gap-2 text-sm">
          <p>PnL <span className={`num ${s.pnl < 0 ? "text-rose-400" : "text-emerald-400"}`}>{usd(s.pnl)}</span></p>
          <p>Equity <span className="num">{usd(s.equity)}</span></p>
          <p>{s.liquidated ? <span className="font-semibold text-rose-400">Liquidated</span> : <span className="text-emerald-400">Survives</span>}</p>
        </div>
        <ShowMath info={{ formula: "PnL = ±q·(P′ − E); liquidated if C + PnL ≤ m·q·P′ (estimate, isolated margin)", inputs: { "P′": s.price, q: p.size, E: p.entry, C: p.collateral, m: p.margin }, source: "Pyth price, your position" }} />
      </div>

      <div className="space-y-2">
        <p className="label">Funding across SOL perp venues · Data by CoinGecko</p>
        {funding?.venues.length ? (
          <>
            <p className="text-sm">
              Median <span className="num">{funding.median}</span> across {funding.venues.length} venues, as CoinGecko reports it.
              <ShowMath info={{ formula: "median of each venue's funding_rate", inputs: Object.fromEntries(funding.venues.map((v) => [`${v.market} ${v.symbol}`, v.rate])), source: "CoinGecko /derivatives", at: fundingAt }} />
            </p>
            <p className="text-xs text-zinc-500">
              CoinGecko gives the rate rounded and without its interval, so we do not turn it into a daily cost. Most of these venues charge every 8 hours, in percent.
              Jupiter Perps has no funding: it charges a borrow fee instead.
            </p>
          </>
        ) : (
          <p className="text-sm text-zinc-500">Funding data unavailable.</p>
        )}
      </div>
    </section>
  );
}
