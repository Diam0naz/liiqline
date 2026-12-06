/** Pure math: no I/O, no clock, no network. */
export type Side = "long" | "short";
export interface Position { side: Side; size: number; entry: number; collateral: number }

function positive(v: number, name: string): void {
  if (!Number.isFinite(v) || v <= 0) throw new RangeError(`${name} must be > 0`);
}
function checkPosition(p: Position): void {
  positive(p.size, "size"); positive(p.entry, "entry"); positive(p.collateral, "collateral");
}
function checkMargin(m: number): void {
  if (!(m >= 0 && m < 1)) throw new RangeError("maintenance margin must be in [0, 1)");
}

/** Isolated-margin estimate, fees ignored. null = a long that cannot be liquidated above $0. */
export function liquidationPrice(p: Position, m: number): number | null {
  checkPosition(p); checkMargin(m);
  const n = p.size * p.entry;
  if (p.side === "short") return (n + p.collateral) / (p.size * (1 + m));
  const price = (n - p.collateral) / (p.size * (1 - m));
  return price > 0 ? price : null;
}

export function liquidationDistance(mark: number, liq: number): number {
  positive(mark, "mark");
  return Math.abs(mark - liq) / mark;
}

export function pnl(p: Position, price: number): number {
  return p.size * (price - p.entry) * (p.side === "long" ? 1 : -1);
}

/** Simulate moving the mark by `shock` (-0.1 = -10%). */
export function shock(p: Position, mark: number, change: number, m: number) {
  checkPosition(p); checkMargin(m); positive(mark, "mark");
  const price = mark * (1 + change);
  positive(price, "shocked price");
  const gain = pnl(p, price);
  const equity = p.collateral + gain;
  return { price, pnl: gain, equity, liquidated: equity <= m * p.size * price };
}

/** Rate for one interval -> hourly. `rate` is a fraction (0.0001 = 0.01%). */
export function hourlyFunding(rate: number, intervalHours: number): number {
  positive(intervalHours, "intervalHours");
  return rate / intervalHours;
}
export const fundingApr = (hourly: number): number => hourly * 24 * 365;

/** Positive = the trader pays. Positive funding means longs pay shorts. */
export function fundingCostPerDay(size: number, mark: number, hourly: number, side: Side): number {
  return Math.abs(size * mark) * hourly * 24 * (side === "long" ? 1 : -1);
}

export function median(xs: readonly number[]): number {
  if (xs.length === 0) throw new RangeError("median of empty list");
  const s = [...xs].sort((a, b) => a - b);
  const mid = s.length >> 1;
  return s.length % 2 ? s[mid]! : (s[mid - 1]! + s[mid]!) / 2;
}

export function wilson(hits: number, n: number, z = 1.96): { low: number; high: number } {
  if (n <= 0 || hits < 0 || hits > n) throw new RangeError("invalid hits/n");
  const f = hits / n, z2 = z * z, d = 1 + z2 / n;
  const c = (f + z2 / (2 * n)) / d;
  const h = (z * Math.sqrt((f * (1 - f)) / n + z2 / (4 * n * n))) / d;
  return { low: Math.max(0, c - h), high: Math.min(1, c + h) };
}

/** `prices` must be evenly spaced hourly. Only complete windows are counted. */
export function touchFrequency(prices: readonly number[], k: number, horizon = 24) {
  if (!(k > 0 && k < 1)) throw new RangeError("k must be in (0, 1)");
  if (!Number.isInteger(horizon) || horizon < 1) throw new RangeError("horizon must be a positive integer");
  prices.forEach((p) => positive(p, "price"));
  const windows = prices.length - horizon;
  if (windows < 1) throw new RangeError("not enough prices");
  let hits = 0, indWindows = 0, indHits = 0;
  for (let t = 0; t < windows; t++) {
    const hit = Math.min(...prices.slice(t, t + horizon + 1)) <= prices[t]! * (1 - k);
    if (hit) hits++;
    if (t % horizon === 0) { indWindows++; if (hit) indHits++; }
  }
  return {
    windows, hits, freq: hits / windows,
    independent: { windows: indWindows, hits: indHits, freq: indHits / indWindows, interval: wilson(indHits, indWindows) },
  };
}

/**
 * How often SOL fell `drop` (a fraction) within `hours`, from hourly prices: the history's answer to
 * "what should cover for this fall cost?". The interval uses non-overlapping windows only, so it is honest.
 * Hourly prices miss falls that recover inside the hour, so the true rate is likely a little higher.
 */
export function historicalOdds(prices: readonly number[], drop: number, hours: number) {
  if (!(drop < 1)) throw new RangeError("drop must be below 1");
  const horizon = Math.max(1, Math.ceil(hours));
  if (drop <= 0) return { freq: 1, low: 1, high: 1, windows: 0, hits: 0, horizon }; // already at or below the line
  const t = touchFrequency(prices, drop, horizon);
  return { freq: t.freq, low: t.independent.interval.low, high: t.independent.interval.high, windows: t.windows, hits: t.hits, horizon };
}

export type Verdict = "cheap" | "fair" | "expensive";

/** Compare a market's YES price with the history's range. Inside the range is "fair". */
export function valueVerdict(yesPrice: number, odds: { low: number; high: number }): Verdict {
  if (!(yesPrice >= 0 && yesPrice <= 1)) throw new RangeError("yesPrice must be in [0, 1]");
  return yesPrice < odds.low ? "cheap" : yesPrice > odds.high ? "expensive" : "fair";
}

/** pm-AMM accepts 100..9900 bps. */
export function startingBps(freq: number, min = 100, max = 9900): number {
  if (!(freq >= 0 && freq <= 1)) throw new RangeError("freq must be in [0, 1]");
  return Math.min(max, Math.max(min, Math.round(freq * 10_000)));
}

export function strikePrice(s0: number, k: number): number {
  positive(s0, "s0");
  if (!(k > 0 && k < 1)) throw new RangeError("k must be in (0, 1)");
  return s0 * (1 - k);
}

/**
 * Shares paying $1 on a touch that cover the further loss from today's price (`mark`) down to the strike,
 * capped at the equity left in the position (what liquidation would take). A loss already taken before
 * today is not covered: cover only protects from now on. Shorts gain in a crash: 0.
 */
export function hedgeShares(p: Position, mark: number, strike: number): number {
  checkPosition(p); positive(mark, "mark"); positive(strike, "strike");
  if (p.side === "short") return 0;
  const equity = Math.max(0, p.collateral + pnl(p, mark));
  return Math.min(equity, Math.max(0, p.size * (mark - strike)));
}

/** Collateral a long needs so its liquidation price sits at `target`. 0 if already enough. */
export function collateralForLiquidationAt(p: Position, m: number, target: number): number {
  checkPosition(p); checkMargin(m); positive(target, "target");
  const need = p.side === "long"
    ? p.size * p.entry - target * p.size * (1 - m)
    : target * p.size * (1 + m) - p.size * p.entry;
  return Math.max(0, need - p.collateral);
}

/** Perp PnL alone, and with a touch hedge, at a range of prices (for the payoff chart).
 *  The hedge pays `shares` USDC if the price touches the strike at any time, even if it recovers;
 *  the chart shows the case where the final price is the path's lowest point. */
export function payoffCurve(p: Position, mark: number, strike: number, shares: number, cost: number, from = -0.3, to = 0.3, steps = 61) {
  checkPosition(p); positive(mark, "mark"); positive(strike, "strike");
  if (!(shares >= 0) || !(cost >= 0) || !(steps >= 2) || !(to > from)) throw new RangeError("bad curve input");
  return Array.from({ length: steps }, (_, i) => {
    const price = mark * (1 + from + ((to - from) * i) / (steps - 1));
    const perp = Math.max(-p.collateral, pnl(p, price));
    return { price, perp, hedged: perp + (price <= strike ? shares : 0) - cost };
  });
}
