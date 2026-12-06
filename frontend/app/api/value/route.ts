/** The value check for every open market: its YES price next to how often SOL fell that far in that much time. */
import { NextResponse } from "next/server";
import { allMarketValues } from "@/lib/checkup";

export const dynamic = "force-dynamic";
// Prices move every few seconds; a short CDN cache keeps CoinGecko and the RPC calm under load.
const CDN = { "Cache-Control": "public, s-maxage=30, stale-while-revalidate=120" };

export async function GET() {
  try {
    const { at, solPrice, values, source, note } = await allMarketValues();
    return NextResponse.json({ at, solPrice, values, source, note }, { headers: CDN });
  } catch (e) {
    return NextResponse.json({ error: e instanceof Error ? e.message : "The value check failed" }, { status: 502 });
  }
}
