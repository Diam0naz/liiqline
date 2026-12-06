import "server-only";
/**
 * The value check and the position checkup, shared by their API routes and the assistant.
 * Value check: a market's YES price next to how often SOL actually fell that far in that much time (CoinGecko history).
 * Checkup: any wallet's SOL perp positions (Jupiter Perps, mainnet, read-only), how far each is from liquidation,
 * how often history says SOL falls that far in a day, and what cover in an open market would cost.
 */
import { Connection } from "@solana/web3.js";
import { PmAmmClient, type MarketAccount } from "@pm-amm/sdk";
import { historicalOdds, valueVerdict, type Verdict } from "@liqline/core";
import { fetchJupiterSolPositions, hourlyPrices, type JupiterPosition } from "@liqline/data";
import { CLUSTERS, PM_AMM, fetchMarkets, listCrashMarkets, marketState, readPythSol, usdcForShares, type Cluster, type CrashMarket } from "@liqline/markets";

export const HISTORY_DAYS = 365;
export const HISTORY_SOURCE = `Data by CoinGecko API: hourly SOL/USD prices, last ${HISTORY_DAYS} days`;
export const HOURLY_NOTE = "Hourly prices miss falls that recover within the hour, so the real rate is likely a little higher.";

// ---------------------------------------------------------------- shared reads

const cluster = () => (process.env.NEXT_PUBLIC_CLUSTER || "devnet") as Cluster;
let conn: Connection | null = null;
export function connection(): Connection {
  const rpc = process.env.KEEPER_RPC_URL || process.env.NEXT_PUBLIC_RPC_URL;
  if (!rpc) throw new Error("no RPC configured on the server");
  return (conn ??= new Connection(rpc, "confirmed"));
}
export const pmClient = () => PmAmmClient.readOnly(connection(), PM_AMM, CLUSTERS[cluster()].usdc);

export interface Loaded { crash: CrashMarket; account: MarketAccount | null; name: string }

export async function loadMarkets(): Promise<Loaded[]> {
  const crashes = await listCrashMarkets(connection());
  const accounts = await fetchMarkets(pmClient(), crashes.map((c) => c.market));
  return crashes.map((crash, i) => {
    const account = accounts[i] ?? null;
    return { crash, account, name: account ? Buffer.from(account.name).toString("utf8").replace(/\0+$/, "") : "" };
  });
}

/** A year of hourly SOL prices, shared by every caller on this server instance for an hour. */
let history: { at: number; prices: Promise<number[]> } | null = null;
export function solHistory(): Promise<number[]> {
  if (history && Date.now() - history.at < 3_600_000) return history.prices;
  const base = process.env.COINGECKO_API_BASE, key = process.env.COINGECKO_API_KEY;
  if (!base || !key) return Promise.reject(new Error("CoinGecko is not configured on the server"));
  // On the hour, so every instance asks CoinGecko the same question and Next.js' data cache can answer it.
  const hour = Math.floor(Date.now() / 3_600_000) * 3_600_000;
  const prices = hourlyPrices({ base, key }, HISTORY_DAYS, hour, "solana", 3600).then((h) => h.prices);
  history = { at: Date.now(), prices };
  prices.catch(() => { history = null; }); // don't keep a failure for an hour
  return prices;
}

// ---------------------------------------------------------------- value check

export interface MarketValue {
  market: string;
  name: string;
  strike: number;
  endTs: number;
  /** The pool's YES price now: what the market charges for a touch. */
  yesPrice: number;
  /** How far SOL must fall from the live Pyth price to touch the strike. */
  fallNeeded: number;
  hoursLeft: number;
  /** Share of past windows of the same length in which SOL fell that far, with a 95% range. */
  history: { freq: number; low: number; high: number; windows: number; hits: number; horizonHours: number };
  verdict: Verdict;
  /** One sentence for people. */
  words: string;
}

const pct = (v: number) => `${(v * 100).toFixed(1)}%`;
export const VERDICT_WORDS: Record<Verdict, string> = { cheap: "looks cheap next to history", fair: "is in line with history", expensive: "looks expensive next to history" };

/** Null for markets that aren't open for trading (ended, settled or touched). */
export function marketValue(m: Loaded, solPrice: number, prices: readonly number[], nowS = Math.floor(Date.now() / 1000)): MarketValue | null {
  if (!m.account || m.account.resolved || m.crash.touched || nowS >= m.crash.endTs) return null;
  const yesPrice = marketState(m.account, nowS).price;
  const fallNeeded = (solPrice - m.crash.strike) / solPrice;
  const hoursLeft = (m.crash.endTs - nowS) / 3600;
  const o = historicalOdds(prices, fallNeeded, hoursLeft);
  const verdict = valueVerdict(yesPrice, o);
  const span = o.horizon === 1 ? "an hour" : `${o.horizon} hours`;
  return {
    market: m.crash.market.toBase58(), name: m.name, strike: m.crash.strike, endTs: m.crash.endTs,
    yesPrice, fallNeeded, hoursLeft,
    history: { freq: o.freq, low: o.low, high: o.high, windows: o.windows, hits: o.hits, horizonHours: o.horizon },
    verdict,
    words: fallNeeded <= 0
      ? `SOL is already at or below this line, so a touch is near certain; the market charges ${pct(yesPrice)}.`
      : `The market charges ${pct(yesPrice)} for a touch. Over the last year SOL fell ${pct(fallNeeded)} within ${span} ${pct(o.freq)} of the time (likely ${pct(o.low)}–${pct(o.high)}), so this cover ${VERDICT_WORDS[verdict]}.`,
  };
}

export async function allMarketValues() {
  const [markets, pyth, prices] = await Promise.all([loadMarkets(), readPythSol(connection()), solHistory()]);
  const nowS = Math.floor(Date.now() / 1000);
  const values = markets.map((m) => marketValue(m, pyth.price, prices, nowS)).filter((v): v is MarketValue => v !== null);
  return { at: Date.now(), solPrice: pyth.price, values, markets, prices, source: HISTORY_SOURCE, note: HOURLY_NOTE };
}

// ---------------------------------------------------------------- checkup

export interface CheckedPosition {
  side: "long" | "short";
  size: number;
  sizeUsd: number;
  entry: number;
  mark: number;
  collateral: number;
  leverage: number;
  liquidationPrice: number;
  /** Fraction SOL can fall (for a long) before the venue liquidates. */
  room: number;
  /** How often SOL fell that far within a day over the last year. */
  dayOdds: { freq: number; low: number; high: number; hits?: number } | null;
  summary: string;
  cover: CoverOffer | null;
  coverNote: string;
}

export interface CoverOffer {
  value: MarketValue;
  /** YES shares that pay back the further loss from today's price down to the strike (each pays 1 USDC). */
  shares: number;
  costUsdc: number | null;
  /** True if the market's line sits above the liquidation price, so it pays before the position is closed. */
  paysFirst: boolean;
}

const usd = (v: number) => `$${v.toLocaleString("en-US", { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;

function checkOne(p: JupiterPosition, values: MarketValue[], markets: Loaded[], prices: readonly number[]): CheckedPosition {
  const liq = p.venueLiquidationPrice;
  const base = { side: p.side, size: p.size, sizeUsd: p.sizeUsd, entry: p.entry, mark: p.mark, collateral: p.collateral, leverage: p.leverage, liquidationPrice: liq };
  if (p.side === "short") {
    const room = (liq - p.mark) / p.mark;
    return { ...base, room, dayOdds: null, cover: null,
      summary: `A ${p.size.toFixed(2)} SOL short at ${p.leverage.toFixed(1)}x. It is closed if SOL rises ${pct(room)} to ${usd(liq)}.`,
      coverNote: "A short gains when SOL falls, so crash cover doesn't protect it." };
  }
  const room = (p.mark - liq) / p.mark;
  const o = room > 0 ? historicalOdds(prices, room, 24) : null;
  const summary = room > 0
    ? `A ${p.size.toFixed(2)} SOL long at ${p.leverage.toFixed(1)}x. If SOL falls ${pct(room)} to ${usd(liq)}, it is closed and its collateral is lost. ${o!.hits === 0 ? "SOL never fell that far within a day over the last year." : `Over the last year SOL fell that far within a day ${pct(o!.freq)} of the time.`}`
    : `A ${p.size.toFixed(2)} SOL long at ${p.leverage.toFixed(1)}x, already at or past its liquidation price of ${usd(liq)}.`;
  // Prefer markets whose line is above the liquidation price (they pay before the position is closed), then the one with most time left.
  const ranked = values.map((v) => ({ v, paysFirst: v.strike > liq })).sort((a, b) => Number(b.paysFirst) - Number(a.paysFirst) || b.v.endTs - a.v.endTs);
  const pick = ranked[0];
  if (!pick || room <= 0) return { ...base, room, dayOdds: o && { freq: o.freq, low: o.low, high: o.high }, summary, cover: null, coverNote: room <= 0 ? "Too late for cover to help this position." : "No market is open for trading right now. A new one opens every day." };
  // Cover the further loss from today's price down to the line, no more than the equity left in the position.
  const equity = Math.max(0, p.collateral + p.size * (p.mark - p.entry));
  const shares = Math.round(Math.min(equity, Math.max(0, p.size * (p.mark - pick.v.strike))) * 100) / 100;
  const account = markets.find((m) => m.crash.market.toBase58() === pick.v.market)!.account!;
  const raw = shares > 0 ? usdcForShares(account, "yes", Math.ceil(shares * 1e6)) : 0;
  const costUsdc = raw === null ? null : Math.round(raw / 1e4) / 100;
  const far = pick.paysFirst && pick.v.strike > liq * 1.1;
  const where = pick.paysFirst
    ? `pay if SOL touches ${usd(pick.v.strike)}, before your liquidation at ${usd(liq)}${far ? `. That line is well above your liquidation price, so a touch would cost you about ${usd(shares)} but not close the position` : ""}`
    : `pay only if SOL touches ${usd(pick.v.strike)}, which is below your liquidation at ${usd(liq)}, so it would pay only after the position is closed`;
  const coverNote = shares <= 0
    ? "This position doesn't lose money at any open market's line, so it needs no cover there."
    : `${shares} YES shares in “${pick.v.name}” would ${where}. ${costUsdc === null ? "The pool is too small to sell that many." : `They cost about ${usd(costUsdc)} now and pay ${usd(shares)}.`} ${pick.v.words}`;
  return { ...base, room, dayOdds: o && { freq: o.freq, low: o.low, high: o.high, hits: o.hits }, summary, cover: shares > 0 ? { value: pick.v, shares, costUsdc, paysFirst: pick.paysFirst } : null, coverNote };
}

export async function checkup(wallet: string) {
  const positions = await fetchJupiterSolPositions(wallet);
  const v = await allMarketValues();
  return {
    at: Date.now(),
    wallet,
    solPrice: v.solPrice,
    positions: positions.map((p) => checkOne(p, v.values, v.markets, v.prices)),
    sources: [
      "Positions: Jupiter Perps public API (Solana mainnet, read-only)",
      `Cover markets and the settlement price: Liqline on Solana ${cluster()}, Pyth SOL/USD`,
      HISTORY_SOURCE,
    ],
    note: HOURLY_NOTE,
  };
}
