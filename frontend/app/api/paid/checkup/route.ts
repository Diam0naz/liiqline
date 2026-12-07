/** Paid (x402): position checkup for any wallet's SOL, BTC and ETH perps on Jupiter Perps. */
import { NextResponse, type NextRequest } from "next/server";
import { withX402 } from "@x402/next";
import { checkup } from "@/lib/checkup";
import { priced, server } from "@/lib/x402";

export const dynamic = "force-dynamic";

async function handler(req: NextRequest): Promise<NextResponse<unknown>> {
  const wallet = (req.nextUrl.searchParams.get("wallet") ?? "").trim();
  if (!/^[1-9A-HJ-NP-Za-km-z]{32,44}$/.test(wallet)) return NextResponse.json({ error: "wallet must be a Solana address" }, { status: 400 });
  try {
    return NextResponse.json(await checkup(wallet));
  } catch (e) {
    return NextResponse.json({ error: e instanceof Error ? e.message : "The checkup failed" }, { status: 502 });
  }
}

export const GET = withX402(handler, priced(2, "Liqline position checkup: a wallet's SOL, BTC and ETH perp positions on Jupiter Perps, with liquidation price, room before liquidation, how often that asset fell that far in a day, and the crash cover on the same asset that would pay first.", {
  input: { wallet: "3u4UWHcbdFVCJtNyRpb8gvkLbrvrq8iGJPvBhvZxvMUD" },
  inputSchema: { properties: { wallet: { type: "string", description: "Solana address" } }, required: ["wallet"] },
  output: { example: { positions: [{ side: "long", liquidationPrice: 41.2, room: 0.29, dayOdds: { freq: 0.004 } }] } },
}), server);
