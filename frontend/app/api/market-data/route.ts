/**
 * CoinGecko data for the app, for one perp asset (?asset=SOL, BTC or ETH; SOL by default): how often it fell
 * 5% and 10% within a day, funding across venues, and its latest hourly price. Runs on the server so the API key
 * never reaches the browser. Cached for an hour per asset.
 */
import { NextResponse } from "next/server";
import { median, touchFrequency } from "@liqline/core";
import { PERP_ASSETS, fetchPerps, hourlyPrices, type PerpAsset } from "@liqline/data";
import { FEED_ASSETS } from "@liqline/markets";

export const dynamic = "force-dynamic";
// Public data: let Vercel's CDN serve it for an hour, and a stale copy while it refreshes, so no visitor waits for CoinGecko.
const CDN = { "Cache-Control": "public, s-maxage=3600, stale-while-revalidate=86400" };
const TTL = 3_600_000;
const cache = new Map<PerpAsset, { at: number; body: unknown }>();

export async function GET(req: Request) {
  const asked = (new URL(req.url).searchParams.get("asset") ?? "SOL").toUpperCase();
  if (!(PERP_ASSETS as readonly string[]).includes(asked)) return NextResponse.json({ error: `asset must be one of ${PERP_ASSETS.join(", ")}` }, { status: 400 });
  const asset = asked as PerpAsset;
  const hit = cache.get(asset);
  if (hit && Date.now() - hit.at < TTL) return NextResponse.json(hit.body, { headers: CDN });
  const base = process.env.COINGECKO_API_BASE, key = process.env.COINGECKO_API_KEY;
  if (!base || !key) return NextResponse.json({ error: "CoinGecko is not configured on the server" }, { status: 503 });
  const coin = FEED_ASSETS.find((a) => a.symbol === asset)!.coingecko;
  try {
    const now = Date.now();
    const lookback = Number(process.env.LOOKBACK_DAYS || 365);
    const [history, perps] = await Promise.all([hourlyPrices({ base, key }, lookback, Math.floor(now / 3_600_000) * 3_600_000, coin, 3600), fetchPerps({ base, key }, asset, now)]);
    const touch = Object.fromEntries([5, 10].map((k) => {
      const t = touchFrequency(history.prices, k / 100);
      return [k, { hits: t.hits, windows: t.windows, freq: t.freq, nonOverlapping: t.independent }];
    }));
    const rates = perps.map((p) => p.funding_rate);
    const body = {
      at: now,
      asset,
      lookbackDays: lookback,
      hours: history.prices.length,
      filledHours: history.filled,
      from: history.fromMs,
      to: history.toMs,
      /** The last hourly close: only a fallback when Pyth's on-chain price is stale. */
      lastPrice: history.prices[history.prices.length - 1] ?? null,
      touch,
      funding: {
        venues: perps.map((p) => ({ market: p.market, symbol: p.symbol, rate: p.funding_rate })),
        median: rates.length ? median(rates) : null,
      },
    };
    cache.set(asset, { at: now, body });
    return NextResponse.json(body, { headers: CDN });
  } catch (e) {
    return NextResponse.json({ error: e instanceof Error ? e.message : "CoinGecko request failed" }, { status: 502 });
  }
}
