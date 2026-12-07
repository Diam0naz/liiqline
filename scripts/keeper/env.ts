/** Keeper settings, shared by every keeper script. */
import fs from "node:fs";
import bs58 from "bs58";
import { AnchorProvider, Wallet } from "@anchor-lang/core";
import { Connection, Keypair, type ConnectionConfig } from "@solana/web3.js";
import { CLUSTERS, Liqline, failoverFetch, hideKeys, rpcEndpoints, type Cluster } from "../../packages/markets/src/index";

export const sleep = (ms: number) => new Promise<void>((r) => setTimeout(r, ms));
export const log = (event: string, data: Record<string, unknown> = {}) =>
  console.log(JSON.stringify({ t: new Date().toISOString(), event, ...data }));

function keypair(): Keypair {
  const raw = process.env.KEEPER_KEYPAIR?.trim();
  if (raw) return Keypair.fromSecretKey(raw.startsWith("[") ? Uint8Array.from(JSON.parse(raw) as number[]) : bs58.decode(raw));
  // Local development only: the devnet keeper file, never committed.
  return Keypair.fromSecretKey(Uint8Array.from(JSON.parse(fs.readFileSync(".keys/devnet-keeper.json", "utf8")) as number[]));
}

export async function setup() {
  const cluster = (process.env.NEXT_PUBLIC_CLUSTER || "devnet") as Cluster;
  if (!(cluster in CLUSTERS)) throw new Error(`unknown cluster ${cluster}`);
  // Every call goes to the best provider available (Helius, Alchemy, any URL given, the public RPC), skipping one
  // that is down or over its limit. Network drops that hit every provider are retried; resending is safe.
  const failover = failoverFetch(rpcEndpoints(process.env, cluster), (event, detail) => log(event, detail));
  const conn = new Connection(rpcEndpoints(process.env, cluster)[0]!.url, {
    commitment: "confirmed",
    fetch: (async (url: RequestInfo | URL, init?: RequestInit) => {
      for (let i = 0; ; i++) {
        try { return await failover.fetch(url, init); } catch (e) { if (i >= 8) throw e; await sleep(2000); }
      }
    }) as ConnectionConfig["fetch"],
  });
  if ((await conn.getGenesisHash()) !== CLUSTERS[cluster].genesis) throw new Error(`RPC is not ${cluster}`);
  const kp = keypair();
  const liq = new Liqline(new AnchorProvider(conn, new Wallet(kp), { commitment: "confirmed" }), CLUSTERS[cluster].usdc);
  return { cluster, conn, kp, liq };
}

/** Chain time, not this computer's clock. */
export async function chainNow(conn: Connection): Promise<number> {
  for (;;) {
    const t = await conn.getBlockTime(await conn.getSlot("confirmed"));
    if (t !== null) return t;
    await sleep(1000);
  }
}

/** Hide secrets from anything printed. */
export function redact(s: unknown): string {
  const text = [process.env.KEEPER_RPC_URL, process.env.NEXT_PUBLIC_RPC_URL, process.env.HELIUS_API_KEY, process.env.ALCHEMY_API_KEY, process.env.COINGECKO_API_KEY, process.env.KEEPER_KEYPAIR]
    .filter((k): k is string => !!k && k.length > 8)
    .reduce((t, k) => t.split(k).join("***"), String(s instanceof Error ? s.stack ?? s.message : s));
  return hideKeys(text);
}
