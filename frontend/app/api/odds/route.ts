/** Crash odds for crypto and tokenized stocks from CoinGecko history. No asset: the list of assets. */
import { NextResponse } from "next/server";
import { crashOdds, listAssets } from "@/lib/odds";

export const dynamic = "force-dynamic";
const CDN = { "Cache-Control": "public, s-maxage=3600, stale-while-revalidate=86400" };

export async function GET(req: Request) {
  const q = new URL(req.url).searchParams;
  const asset = q.get("asset");
  try {
    if (!asset) return NextResponse.json({ assets: await listAssets() }, { headers: CDN });
    return NextResponse.json(await crashOdds(asset, Number(q.get("drop") ?? 5), Number(q.get("hours") ?? 24)), { headers: CDN });
  } catch (e) {
    return NextResponse.json({ error: e instanceof Error ? e.message : "Crash odds failed" }, { status: 400 });
  }
}
