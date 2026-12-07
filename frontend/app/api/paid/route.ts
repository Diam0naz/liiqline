/** Free: what agents can buy here over x402, at what price, and how to pay. */
import { NextResponse } from "next/server";
import { CATALOG, CIRCLE_USDC, FACILITATOR, PAY_TO, X402_NETWORK } from "@/lib/x402";
import { CLUSTERS } from "@liqline/markets";

export const dynamic = "force-dynamic";

export function GET() {
  const devnet = X402_NETWORK.endsWith(CLUSTERS.devnet.genesis.slice(0, 32));
  return NextResponse.json({
    name: "Liqline data for agents",
    protocol: "x402 v2, scheme exact, on Solana",
    network: X402_NETWORK,
    payTo: PAY_TO,
    facilitator: FACILITATOR,
    pay_with: [{ asset: CIRCLE_USDC, name: "USDC (Circle)" }, ...(devnet ? [{ asset: CLUSTERS.devnet.usdc.toBase58(), name: "Liqline test USDC (devnet; allow this mint in your wallet)" }] : [])],
    how: "Call an endpoint. You get 402 with the price; an x402 client (e.g. @x402/fetch with @x402/svm) pays and retries. The facilitator pays the network fee. You are charged only for successful answers.",
    endpoints: CATALOG.map((c) => ({ method: "GET", path: c.path, price_usd: c.cents / 100, query: c.query, returns: c.returns })),
    data: "Data by CoinGecko API. Live prices and settlement: Pyth on Solana.",
  });
}
