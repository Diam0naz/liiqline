import "server-only";
/** The server's one Solana connection: every API route shares it, and so shares what failover has learned. */
import type { Connection } from "@solana/web3.js";
import { failoverConnection, rpcEndpoints, type Cluster, type Failover, type RpcEndpoint } from "@liqline/markets";

const cluster = () => (process.env.NEXT_PUBLIC_CLUSTER || "devnet") as Cluster;

/** Helius and Alchemy from their keys, then any URL given, then the public RPC. Keys never leave the server. */
export function serverEndpoints(): RpcEndpoint[] {
  return rpcEndpoints({
    HELIUS_API_KEY: process.env.HELIUS_API_KEY,
    ALCHEMY_API_KEY: process.env.ALCHEMY_API_KEY,
    KEEPER_RPC_URL: process.env.KEEPER_RPC_URL,
    NEXT_PUBLIC_RPC_URL: process.env.NEXT_PUBLIC_RPC_URL,
  }, cluster());
}

let shared: { conn: Connection; failover: Failover } | null = null;
export function serverConnection(): Connection {
  shared ??= failoverConnection(serverEndpoints(), { commitment: "confirmed" }, (event, detail) => console.warn(event, JSON.stringify(detail)));
  return shared.conn;
}
/** Which provider answered last and which are being skipped. Names only, never keys. */
export const rpcStatus = () => shared?.failover.status() ?? { last: null, cooling: [], refused: [] };
