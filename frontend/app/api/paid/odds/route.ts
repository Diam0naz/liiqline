/** Paid (x402): crash odds for any asset CoinGecko prices hourly. */
import { NextResponse, type NextRequest } from "next/server";
import { withX402 } from "@x402/next";
import { crashOdds, findAsset } from "@/lib/odds";
import { priced, server } from "@/lib/x402";

export const dynamic = "force-dynamic";

async function handler(req: NextRequest): Promise<NextResponse<unknown>> {
  const q = req.nextUrl.searchParams;
  const asset = await findAsset(q.get("asset") ?? "").catch(() => undefined);
  if (!asset) return NextResponse.json({ error: "Unknown asset. Free list: GET /api/odds" }, { status: 400 });
  try {
    return NextResponse.json(await crashOdds(asset.id, Number(q.get("drop") ?? 5), Number(q.get("hours") ?? 24)));
  } catch (e) {
    return NextResponse.json({ error: e instanceof Error ? e.message : "Crash odds failed" }, { status: 400 });
  }
}

export const GET = withX402(handler, priced(1, "Liqline crash odds: how often an asset (crypto or tokenized stock) fell a given percent within a given number of hours over the last year, from CoinGecko hourly prices, with a 95% range.", {
  input: { asset: "NVDAx", drop: "5", hours: "24" },
  inputSchema: { properties: { asset: { type: "string", description: "Name, symbol or CoinGecko id" }, drop: { type: "number", minimum: 1, maximum: 50 }, hours: { type: "integer", minimum: 1, maximum: 168 } }, required: ["asset"] },
  output: { example: { asset: { id: "nvidia-xstock", symbol: "NVDAX", name: "NVIDIA xStock", kind: "stock" }, dropPct: 5, hours: 24, freq: 0.038, low: 0.02, high: 0.07, hits: 14, windows: 364, words: "Over the last year, NVDAX fell 5% within a day 3.8% of the time (likely 2.0%–7.0%)." } },
}), server);
