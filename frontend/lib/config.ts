import { CLUSTERS, type Cluster } from "@liqline/markets";

export const CLUSTER = (process.env.NEXT_PUBLIC_CLUSTER || "devnet") as Cluster;
export const RPC_URL =
  process.env.NEXT_PUBLIC_RPC_URL || (CLUSTER === "devnet" ? "https://api.devnet.solana.com" : "https://api.mainnet-beta.solana.com");
/**
 * Websocket for transaction confirmations: the public RPC unless set. It needs no key, so it keeps working when a
 * keyed provider runs out of credits.
 */
export const WS_URL = process.env.NEXT_PUBLIC_RPC_WS_URL || (CLUSTER === "devnet" ? "wss://api.devnet.solana.com" : "wss://api.mainnet-beta.solana.com");
export const USDC = CLUSTERS[CLUSTER].usdc;
export const IS_DEVNET = CLUSTER === "devnet";
export const FAUCET = "https://pm-amm-devnet.vercel.app/api/faucet";
/** Our own keeper and test wallets: shown separately in stats so they are not counted as users. */
export const OUR_WALLETS = [
  "5WJJj25oZ6H2Xjf5c3JDDyVSnLuAMWhEmoF9JUuDdLW8",
  "Bi8ZS1ZDKf8eTLtiM8UmDrCgaVBGAXf5BP2DqJGD8QW4",
  "5DNEAuCahCkZBh729bgERWQ5dBtw4hi3DZYSrQf7KCzs",
];

/** The keeper bot's wallet and the devnet SOL sponsor's wallet, watched on the Monitor page. */
export const KEEPER_ADDRESS = "5WJJj25oZ6H2Xjf5c3JDDyVSnLuAMWhEmoF9JUuDdLW8";
export const SPONSOR_ADDRESS = "6YnQk68qXCHznHcAo9hg4EpXFVmCDi44qKCgf7qhx2PU";

export const explorer = (kind: "tx" | "account", id: string) =>
  `https://solscan.io/${kind}/${id}${IS_DEVNET ? "?cluster=devnet" : ""}`;
