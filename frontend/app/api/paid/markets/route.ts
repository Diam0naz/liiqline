/** Paid (x402): every open Liqline crash market with its value check, on every asset. */
import { NextResponse, type NextRequest } from "next/server";
import { withX402 } from "@x402/next";
import { allMarketValues, HISTORY_SOURCE } from "@/lib/checkup";
import { feedMarketValues } from "@/lib/odds";
import { priced, server } from "@/lib/x402";

export const dynamic = "force-dynamic";

async function handler(_req: NextRequest): Promise<NextResponse<unknown>> {
  try {
    const [sol, other] = await Promise.all([allMarketValues(), feedMarketValues()]);
    const markets = [...sol.values.map((v) => ({ asset: "SOL", kind: "crypto", price: sol.solPrice, ...v })), ...other.values];
    return NextResponse.json({ at: Date.now(), markets, sources: [HISTORY_SOURCE, other.source], note: sol.note });
  } catch (e) {
    return NextResponse.json({ error: e instanceof Error ? e.message : "Markets unavailable" }, { status: 502 });
  }
}

export const GET = withX402(handler, priced(1, "Liqline crash markets: every open market (SOL, BTC, tokenized stocks) with its YES price, the fall needed, and a value check against that asset's CoinGecko history.", {
  input: {},
  output: { example: { markets: [{ asset: "SOL", market: "EUHFWrN7dQU4SuVgbnQ8rizfVNUNR8VFtyDpDDu2ZsiG", strike: 54.19, yesPrice: 0.491, fallNeeded: 0.05, verdict: "expensive" }] } },
}), server);
