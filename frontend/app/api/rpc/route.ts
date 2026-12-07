/**
 * The browser's fallback RPC: it forwards Solana JSON-RPC calls through the server's failover (Helius, Alchemy,
 * the public RPC), so keys stay on the server. Only the calls the app makes, at most 64 KB, rate-limited per visitor.
 */
import { NextResponse } from "next/server";
import { serverEndpoints } from "@/lib/rpc";
import { failoverFetch } from "@liqline/markets";

export const dynamic = "force-dynamic";

const ALLOWED = new Set([
  "getAccountInfo", "getMultipleAccounts", "getProgramAccounts", "getBalance", "getTokenAccountBalance", "getTokenAccountsByOwner",
  "getTokenSupply", "getLatestBlockhash", "getBlockHeight", "getSlot", "getBlockTime", "getGenesisHash", "getEpochInfo",
  "getMinimumBalanceForRentExemption", "getFeeForMessage", "getRecentPrioritizationFees", "getSignatureStatuses",
  "getSignaturesForAddress", "getTransaction", "isBlockhashValid", "simulateTransaction", "sendTransaction",
]);
const PER_MINUTE = 240;
const hits = new Map<string, number[]>();
let failover: ReturnType<typeof failoverFetch> | null = null;

export async function POST(req: Request) {
  const ip = req.headers.get("x-forwarded-for")?.split(",")[0]?.trim() || "local";
  const now = Date.now();
  const recent = (hits.get(ip) ?? []).filter((t) => now - t < 60_000);
  if (recent.length >= PER_MINUTE) return NextResponse.json({ jsonrpc: "2.0", id: null, error: { code: 429, message: "Too many requests from this visitor; wait a minute" } }, { status: 429 });
  recent.push(now); hits.set(ip, recent);
  if (hits.size > 5000) hits.clear(); // keep memory bounded

  const body = await req.text();
  if (body.length > 64_000) return NextResponse.json({ jsonrpc: "2.0", id: null, error: { code: -32600, message: "Request too large" } }, { status: 413 });
  let calls: { method?: unknown }[];
  try { const j = JSON.parse(body) as { method?: unknown } | { method?: unknown }[]; calls = Array.isArray(j) ? j : [j]; } catch {
    return NextResponse.json({ jsonrpc: "2.0", id: null, error: { code: -32700, message: "Parse error" } }, { status: 400 });
  }
  if (!calls.length || calls.length > 20 || calls.some((c) => typeof c.method !== "string" || !ALLOWED.has(c.method))) {
    return NextResponse.json({ jsonrpc: "2.0", id: null, error: { code: -32601, message: "Method not supported through this relay" } }, { status: 400 });
  }
  failover ??= failoverFetch(serverEndpoints(), (event, detail) => console.warn(event, JSON.stringify(detail)));
  try {
    const res = await failover.fetch("", { method: "POST", headers: { "content-type": "application/json" }, body });
    return new Response(await res.text(), { status: res.status, headers: { "content-type": "application/json", "cache-control": "no-store" } });
  } catch {
    return NextResponse.json({ jsonrpc: "2.0", id: null, error: { code: -32603, message: "No Solana RPC provider answered" } }, { status: 502 });
  }
}
