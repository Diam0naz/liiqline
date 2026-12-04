"use client";
import { usd } from "./ShowMath";

interface Point { price: number; perp: number; hedged: number }

/** Two lines over the same prices: the perp alone, and the perp plus the hedge. */
export function PayoffChart({ points, strike, mark }: { points: Point[]; strike: number; mark: number }) {
  const W = 560, H = 220, pad = { l: 56, r: 12, t: 12, b: 28 };
  const xs = points.map((p) => p.price), ys = points.flatMap((p) => [p.perp, p.hedged]);
  const x0 = Math.min(...xs), x1 = Math.max(...xs), y0 = Math.min(...ys, 0), y1 = Math.max(...ys, 0);
  const X = (v: number) => pad.l + ((v - x0) / (x1 - x0)) * (W - pad.l - pad.r);
  const Y = (v: number) => H - pad.b - ((v - y0) / (y1 - y0 || 1)) * (H - pad.t - pad.b);
  const line = (k: "perp" | "hedged") => points.map((p, i) => `${i ? "L" : "M"}${X(p.price).toFixed(1)},${Y(p[k]).toFixed(1)}`).join("");
  return (
    <figure className="space-y-1">
      <svg viewBox={`0 0 ${W} ${H}`} className="w-full" role="img" aria-label="Profit and loss with and without the hedge">
        <line x1={pad.l} x2={W - pad.r} y1={Y(0)} y2={Y(0)} stroke="#3f3f46" />
        <line x1={X(strike)} x2={X(strike)} y1={pad.t} y2={H - pad.b} stroke="#f59e0b" strokeDasharray="4 4" />
        <line x1={X(mark)} x2={X(mark)} y1={pad.t} y2={H - pad.b} stroke="#52525b" strokeDasharray="2 4" />
        <path d={line("perp")} fill="none" stroke="#f43f5e" strokeWidth={2} />
        <path d={line("hedged")} fill="none" stroke="#10b981" strokeWidth={2} />
        <text x={pad.l - 6} y={Y(y1) + 4} textAnchor="end" className="fill-zinc-500 text-[10px]">{usd(y1, 0)}</text>
        <text x={pad.l - 6} y={Y(y0)} textAnchor="end" className="fill-zinc-500 text-[10px]">{usd(y0, 0)}</text>
        <text x={X(x0)} y={H - 8} className="fill-zinc-500 text-[10px]">{usd(x0)}</text>
        <text x={X(x1)} y={H - 8} textAnchor="end" className="fill-zinc-500 text-[10px]">{usd(x1)}</text>
        <text x={X(strike) + 4} y={pad.t + 10} className="fill-amber-400 text-[10px]">strike {usd(strike)}</text>
      </svg>
      <figcaption className="flex gap-4 text-xs text-zinc-400">
        <span><span className="text-rose-400">━</span> perp alone</span>
        <span><span className="text-emerald-400">━</span> perp + hedge</span>
        <span>The hedge pays if SOL touches the strike at any time, even if it recovers.</span>
      </figcaption>
    </figure>
  );
}
