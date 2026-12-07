/** CoinGecko client. The key is sent as a header, so it never appears in URLs or errors. */
export interface CoinGeckoConfig { base: string; key: string }
export type Point = readonly [ms: number, price: number];
const HOUR = 3_600_000, DAY = 24 * HOUR;
const sleep = (ms: number) => new Promise<void>((r) => setTimeout(r, ms));

/** `revalidate` (seconds) lets Next.js keep the answer in its data cache, shared by every server instance; elsewhere it is ignored. */
async function get(cfg: CoinGeckoConfig, path: string, revalidate?: number): Promise<unknown> {
  const header = cfg.base.includes("pro-api") ? "x-cg-pro-api-key" : "x-cg-demo-api-key";
  for (let attempt = 0; ; attempt++) {
    const last = attempt >= 5;
    let res: Response;
    try {
      const init: RequestInit & { next?: { revalidate: number } } = { headers: { [header]: cfg.key }, signal: AbortSignal.timeout(30_000) };
      if (revalidate) init.next = { revalidate };
      res = await fetch(cfg.base + path, init);
    } catch (e) {
      if (last) throw e;
      await sleep(1500 * (attempt + 1));
      continue;
    }
    if (res.ok) return res.json();
    if (last || (res.status !== 429 && res.status < 500)) throw new Error(`CoinGecko ${res.status} for ${path.split("?")[0]}`);
    await sleep(3000 * (attempt + 1));
  }
}

/** Put points on an even hourly grid. Gaps up to `maxGap` hours reuse the last price; larger gaps throw. */
export function hourlyGrid(points: readonly Point[], maxGap = 3) {
  const byHour = new Map<number, number>();
  for (const [ms, price] of [...points].sort((a, b) => a[0] - b[0])) {
    if (!(price > 0)) throw new RangeError("bad price");
    byHour.set(Math.floor(ms / HOUR), price); // last point in each hour
  }
  if (byHour.size === 0) throw new RangeError("no points");
  const hours = [...byHour.keys()], first = hours[0]!, last = hours[hours.length - 1]!;
  const prices: number[] = [];
  let filled = 0, gap = 0;
  for (let h = first; h <= last; h++) {
    const p = byHour.get(h);
    if (p === undefined) {
      filled++;
      if (++gap > maxGap) throw new RangeError(`price gap over ${maxGap}h`);
      prices.push(prices[prices.length - 1]!);
    } else {
      gap = 0;
      prices.push(p);
    }
  }
  return { prices, filled, fromMs: first * HOUR, toMs: last * HOUR };
}

/**
 * Up to 365 days of hourly prices, in 90-day chunks (longer requests return daily data).
 * Pass `revalidate` with an hour-rounded `nowMs` to share the answer through Next.js' data cache.
 */
export async function hourlyPrices(cfg: CoinGeckoConfig, days: number, nowMs: number, coin = "solana", revalidate?: number) {
  if (!(days >= 2 && days <= 365)) throw new RangeError("days must be in [2, 365]");
  const points: Point[] = [];
  // Exactly 365 days can fall just outside the plan's history limit: keep one hour of margin.
  const start = nowMs - days * DAY + (days === 365 ? HOUR : 0);
  for (let from = start; from < nowMs; from += 90 * DAY) {
    const to = Math.min(from + 90 * DAY, nowMs);
    const lo = to - from <= DAY ? to - 2 * DAY : from; // spans of a day or less may not be hourly
    const body = (await get(cfg, `/coins/${coin}/market_chart/range?vs_currency=usd&from=${Math.floor(lo / 1000)}&to=${Math.floor(to / 1000)}`, revalidate)) as { prices: Point[] };
    const p = body.prices;
    // An asset listed less than a year ago has no prices in its first chunks: start from its listing.
    if (p.length === 0 && points.length === 0) continue;
    if (p.length < 2 || (p[p.length - 1]![0] - p[0]![0]) / (p.length - 1) > 1.5 * HOUR) throw new Error("CoinGecko did not return hourly data");
    points.push(...p);
  }
  return hourlyGrid(points);
}

export interface CoinHit { id: string; symbol: string; name: string; market_cap_rank: number | null }

/** CoinGecko's search, coins only. Used to list tokenized stocks (query "xstock"). */
export async function searchCoins(cfg: CoinGeckoConfig, query: string, revalidate?: number): Promise<CoinHit[]> {
  const body = (await get(cfg, `/search?query=${encodeURIComponent(query)}`, revalidate)) as { coins?: CoinHit[] };
  return (body.coins ?? []).map(({ id, symbol, name, market_cap_rank }) => ({ id, symbol, name, market_cap_rank }));
}

/** Prices between two unix times, as CoinGecko returns them (granularity depends on the span). */
export async function priceRange(cfg: CoinGeckoConfig, fromS: number, toS: number, coin = "solana"): Promise<Point[]> {
  const body = (await get(cfg, `/coins/${coin}/market_chart/range?vs_currency=usd&from=${fromS}&to=${toS}`)) as { prices: Point[] };
  return body.prices;
}

export interface PerpTicker {
  market: string; symbol: string; price: string; index_id: string; contract_type: string;
  funding_rate: number; open_interest: number | null; last_traded_at: number;
}

/** Live perpetuals on one asset (CoinGecko's index_id: "SOL", "BTC", "ETH"), dropping dated futures and stale tickers. */
export function assetPerps(all: readonly PerpTicker[], index: string, nowMs: number, maxAgeSecs = 3600): PerpTicker[] {
  return all.filter((t) => t.index_id === index && t.contract_type === "perpetual" && nowMs / 1000 - t.last_traded_at <= maxAgeSecs);
}
export const solPerps = (all: readonly PerpTicker[], nowMs: number, maxAgeSecs = 3600) => assetPerps(all, "SOL", nowMs, maxAgeSecs);

/** `funding_rate` is kept as CoinGecko reports it: rounded, with no interval. Do not treat it as hourly. */
export async function fetchPerps(cfg: CoinGeckoConfig, index: string, nowMs: number): Promise<PerpTicker[]> {
  return assetPerps((await get(cfg, "/derivatives")) as PerpTicker[], index, nowMs);
}
export const fetchSolPerps = (cfg: CoinGeckoConfig, nowMs: number) => fetchPerps(cfg, "SOL", nowMs);

export * from "./jupiter";
