/** Jupiter Perps SOL positions for a wallet (mainnet, read-only), and how many BTC or ETH positions it also has. */
import { NextResponse } from "next/server";
import { fetchJupiterPositions } from "@liqline/data";

export const dynamic = "force-dynamic";

export async function GET(req: Request) {
  const wallet = new URL(req.url).searchParams.get("wallet") ?? "";
  try {
    const all = await fetchJupiterPositions(wallet);
    return NextResponse.json({ at: Date.now(), positions: all.filter((p) => p.asset === "SOL"), others: all.filter((p) => p.asset !== "SOL").map((p) => p.asset) });
  } catch (e) {
    return NextResponse.json({ error: e instanceof Error ? e.message : "Jupiter request failed" }, { status: 400 });
  }
}
