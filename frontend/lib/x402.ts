import "server-only";
/**
 * Paid API for agents over x402: an agent calls an endpoint, gets HTTP 402 with the price, pays in USDC on Solana
 * and retries. The facilitator checks the payment and sends it (it pays the network fee, so the agent needs no SOL).
 * Payment settles only when the answer is a success (status < 400): a bad request costs nothing.
 *
 * Settings (all optional):
 * - X402_PAY_TO: who is paid. Default: the keeper's address. It needs a token account for each accepted mint.
 * - X402_FACILITATOR_URL: default https://x402.org/facilitator, which serves Solana devnet.
 */
import { HTTPFacilitatorClient } from "@x402/core/server";
import { x402ResourceServer } from "@x402/next";
import { ExactSvmScheme } from "@x402/svm/exact/server";
import { bazaarResourceServerExtension, declareDiscoveryExtension } from "@x402/extensions/bazaar";
import { CLUSTERS, type Cluster } from "@liqline/markets";
import { KEEPER_ADDRESS } from "./config";

const cluster = (process.env.NEXT_PUBLIC_CLUSTER || "devnet") as Cluster;
/** CAIP-2 ids: "solana:" + the first 32 characters of the genesis hash. */
export const X402_NETWORK = `solana:${CLUSTERS[cluster].genesis.slice(0, 32)}` as const;
export const PAY_TO = process.env.X402_PAY_TO || KEEPER_ADDRESS;
export const FACILITATOR = process.env.X402_FACILITATOR_URL || "https://x402.org/facilitator";
/** Circle's USDC on this cluster: what x402 wallets pay with by default. */
export const CIRCLE_USDC = cluster === "devnet" ? "4zMMC9srt5Ri5X14GAgXhaHii3GnPAEERYPJgZJDncDU" : "EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v";

export const server = new x402ResourceServer(new HTTPFacilitatorClient({ url: FACILITATOR }))
  .register(X402_NETWORK, new ExactSvmScheme())
  .registerExtension(bazaarResourceServerExtension);

/**
 * How an endpoint is paid: in Circle USDC (the default for x402 wallets) or, on devnet, in the test USDC the app's
 * markets use (wallets must allow that mint). `cents` is the price in US cents; both tokens have 6 decimals.
 */
export function priced(cents: number, description: string, discovery: Parameters<typeof declareDiscoveryExtension>[0]) {
  const amount = String(cents * 10_000);
  const accepts = [{ scheme: "exact", network: X402_NETWORK, payTo: PAY_TO, price: { amount, asset: CIRCLE_USDC } }];
  if (cluster === "devnet") accepts.push({ scheme: "exact", network: X402_NETWORK, payTo: PAY_TO, price: { amount, asset: CLUSTERS.devnet.usdc.toBase58() } });
  return { accepts, description, mimeType: "application/json", extensions: { ...declareDiscoveryExtension(discovery) } };
}

/** The free index of what's for sale, for agents and people. */
export const CATALOG = [
  { path: "/api/paid/odds", cents: 1, query: "asset (name, symbol or CoinGecko id: SOL, BTC, ETH, NVDAx, TSLAx, SPYx…), drop (percent, 1–50), hours (1–168)",
    returns: "How often the asset fell that far within that many hours over the last year, from CoinGecko hourly prices, with a 95% range." },
  { path: "/api/paid/markets", cents: 1, query: "none",
    returns: "Every open Liqline crash market (SOL, BTC, ETH, tokenized stocks…) with its YES price, the fall needed, and a value check against that asset's history: cheap, fair or expensive." },
  { path: "/api/paid/checkup", cents: 2, query: "wallet (a Solana address)",
    returns: "The wallet's SOL, BTC and ETH perp positions on Jupiter Perps: liquidation price, room before liquidation, how often that asset fell that far in a day, and the cover on the same asset that would pay first." },
  { path: "/api/paid/cover", cents: 3, query: "wallet (Solana address with a Jupiter Perps long); optional buyer (who signs, default wallet), asset (SOL, BTC or ETH), shares, max_usdc",
    returns: "An unsigned devnet transaction that buys the crash cover sized to the position (YES shares in the market on the same asset), with the value check. The buyer signs and sends it; nothing is sent for you." },
];
