/** CoinGecko data for the app. Runs on the server so the API key never reaches the browser. Cached for an hour. */
import { NextResponse } from "next/server";
import { median, touchFrequency } from "@liqline/core";
import { fetchSolPerps, hourlyPrices } from "@liqline/data";

export const dynamic = "force-dynamic";
// Public data: let Vercel's CDN serve it for an hour, and a stale copy while it refreshes, so no visitor waits for CoinGecko.
const CDN = { "Cache-Control": "public, s-maxage=3600, stale-while-revalidate=86400" };
const TTL = 3_600_000;
let cache: { at: number; body: unknown } | null = null;

export async function GET() {
  if (cache && Date.now() - cache.at < TTL) return NextResponse.json(cache.body, { headers: CDN });
  const base = process.env.COINGECKO_API_BASE, key = process.env.COINGECKO_API_KEY;
  if (!base || !key) return NextResponse.json({ error: "CoinGecko is not configured on the server" }, { status: 503 });
  try {
    const now = Date.now();
    const lookback = Number(process.env.LOOKBACK_DAYS || 365);
    const [history, perps] = await Promise.all([hourlyPrices({ base, key }, lookback, Math.floor(now / 3_600_000) * 3_600_000, "solana", 3600), fetchSolPerps({ base, key }, now)]);
    const touch = Object.fromEntries([5, 10].map((k) => {
      const t = touchFrequency(history.prices, k / 100);
      return [k, { hits: t.hits, windows: t.windows, freq: t.freq, nonOverlapping: t.independent }];
    }));
    const rates = perps.map((p) => p.funding_rate);
    const body = {
      at: now,
      lookbackDays: lookback,
      hours: history.prices.length,
      filledHours: history.filled,
      from: history.fromMs,
      to: history.toMs,
      touch,
      funding: {
        venues: perps.map((p) => ({ market: p.market, symbol: p.symbol, rate: p.funding_rate })),
        median: rates.length ? median(rates) : null,
      },
    };
    cache = { at: now, body };
    return NextResponse.json(body, { headers: CDN });
  } catch (e) {
    return NextResponse.json({ error: e instanceof Error ? e.message : "CoinGecko request failed" }, { status: 502 });
  }
}
