/** Jupiter Perps positions on one asset (?asset=SOL, BTC or ETH; SOL by default) for a wallet (mainnet, read-only), and which other assets it holds. */
import { NextResponse } from "next/server";
import { PERP_ASSETS, fetchJupiterPositions } from "@liqline/data";

export const dynamic = "force-dynamic";

export async function GET(req: Request) {
  const q = new URL(req.url).searchParams;
  const wallet = q.get("wallet") ?? "";
  const asset = (q.get("asset") ?? "SOL").toUpperCase();
  if (!(PERP_ASSETS as readonly string[]).includes(asset)) return NextResponse.json({ error: `asset must be one of ${PERP_ASSETS.join(", ")}` }, { status: 400 });
  try {
    const all = await fetchJupiterPositions(wallet);
    return NextResponse.json({ at: Date.now(), asset, positions: all.filter((p) => p.asset === asset), others: all.filter((p) => p.asset !== asset).map((p) => p.asset) });
  } catch (e) {
    return NextResponse.json({ error: e instanceof Error ? e.message : "Jupiter request failed" }, { status: 400 });
  }
}
