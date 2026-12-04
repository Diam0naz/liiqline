/** Jupiter Perps SOL positions for a wallet (mainnet, read-only). */
import { NextResponse } from "next/server";
import { fetchJupiterSolPositions } from "@liqline/data";

export const dynamic = "force-dynamic";

export async function GET(req: Request) {
  const wallet = new URL(req.url).searchParams.get("wallet") ?? "";
  try {
    return NextResponse.json({ at: Date.now(), positions: await fetchJupiterSolPositions(wallet) });
  } catch (e) {
    return NextResponse.json({ error: e instanceof Error ? e.message : "Jupiter request failed" }, { status: 400 });
  }
}
