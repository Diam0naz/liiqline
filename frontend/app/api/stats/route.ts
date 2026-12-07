/**
 * Stats and replay, read from chain. For every Liqline market: each swap's signer and the USDC that
 * moved in or out of the pool vault, plus the touch and settle transactions. Cached for 5 minutes.
 */
import { NextResponse } from "next/server";
import { Connection, PublicKey, type ParsedTransactionWithMeta, type TokenBalance } from "@solana/web3.js";
import { CLUSTERS, crashPda, listCrashMarkets, PM_AMM, type Cluster } from "@liqline/markets";
import { PmAmmClient } from "@pm-amm/sdk";
import { hideKeys } from "@liqline/markets";

export const dynamic = "force-dynamic";
const TTL = 300_000;
const FEE = 0.02;
let cache: { at: number; body: unknown } | null = null;

async function allSignatures(conn: Connection, addr: PublicKey): Promise<string[]> {
  const out: string[] = [];
  let before: string | undefined;
  for (;;) {
    const page = await conn.getSignaturesForAddress(addr, { before, limit: 1000 });
    out.push(...page.filter((s) => !s.err).map((s) => s.signature));
    if (page.length < 1000) return out;
    before = page[page.length - 1]!.signature;
  }
}

async function parsed(conn: Connection, sigs: string[]): Promise<ParsedTransactionWithMeta[]> {
  const out: ParsedTransactionWithMeta[] = [];
  for (let i = 0; i < sigs.length; i += 50) {
    const batch = await conn.getParsedTransactions(sigs.slice(i, i + 50), { maxSupportedTransactionVersion: 0 });
    out.push(...batch.filter((t): t is ParsedTransactionWithMeta => !!t));
  }
  return out;
}

const has = (t: ParsedTransactionWithMeta, ix: string) => (t.meta?.logMessages ?? []).some((l) => l === `Program log: Instruction: ${ix}`);

function vaultDelta(t: ParsedTransactionWithMeta, vault: string): number {
  const keys = t.transaction.message.accountKeys.map((k) => k.pubkey.toBase58());
  const idx = keys.indexOf(vault);
  const amt = (list: TokenBalance[] | null | undefined) =>
    Number((list ?? []).find((b) => b.accountIndex === idx)?.uiTokenAmount.amount ?? 0);
  return (amt(t.meta?.postTokenBalances) - amt(t.meta?.preTokenBalances)) / 1e6;
}

export async function GET() {
  if (cache && Date.now() - cache.at < TTL) return NextResponse.json(cache.body);
  const cluster = (process.env.NEXT_PUBLIC_CLUSTER || "devnet") as Cluster;
  const rpc = process.env.KEEPER_RPC_URL || process.env.NEXT_PUBLIC_RPC_URL;
  if (!rpc) return NextResponse.json({ error: "no RPC configured" }, { status: 503 });
  try {
    const conn = new Connection(rpc, {
      commitment: "confirmed",
      // Retry dropped calls: this route makes many, and one failure shouldn't blank the page.
      fetch: async (url, init) => {
        for (let i = 0; ; i++) {
          try { return await fetch(url, init); } catch (e) { if (i >= 4) throw e; await new Promise((r) => setTimeout(r, 1000 * (i + 1))); }
        }
      },
    });
    const pm = PmAmmClient.readOnly(conn, PM_AMM, CLUSTERS[cluster].usdc);
    const markets = [];
    for (const c of await listCrashMarkets(conn)) {
      const vault = pm.marketVault(c.market).toBase58();
      const [txs, crashTxs, account] = await Promise.all([
        allSignatures(conn, c.market).then((s) => parsed(conn, s)),
        allSignatures(conn, crashPda(c.market)).then((s) => parsed(conn, s)),
        pm.fetchMarket(c.market),
      ]);
      const trades = txs.filter((t) => has(t, "Swap")).map((t) => {
        const d = vaultDelta(t, vault);
        // Buy: the pool gets 98% of the input, so input = d / 0.98. Sell: the pool pays the gross amount.
        const volume = d >= 0 ? d / (1 - FEE) : -d;
        return { signer: t.transaction.message.accountKeys[0]!.pubkey.toBase58(), volume, fee: volume * FEE, time: t.blockTime ?? 0, signature: t.transaction.signatures[0]! };
      });
      const touchTx = crashTxs.find((t) => (t.meta?.logMessages ?? []).some((l) => l.includes("Instruction: RecordTouch")));
      const resolveTx = txs.find((t) => has(t, "ResolveMarket"));
      const name = account ? Buffer.from(account.name).toString("utf8").replace(/\0+$/, "") : "";
      markets.push({
        market: c.market.toBase58(), name, strike: c.strike, startTs: c.startTs, endTs: c.endTs, touched: c.touched,
        resolved: account?.resolved ?? false, winningSide: account?.winningSide ?? 0, startBps: account?.initialPriceBps ?? null,
        touchTx: touchTx?.transaction.signatures[0] ?? null, resolveTx: resolveTx?.transaction.signatures[0] ?? null,
        trades,
      });
    }
    const all = markets.flatMap((m) => m.trades);
    const body = {
      at: Date.now(), cluster,
      totals: {
        markets: markets.length,
        trades: all.length,
        wallets: [...new Set(all.map((t) => t.signer))],
        volume: all.reduce((s, t) => s + t.volume, 0),
        fees: all.reduce((s, t) => s + t.fee, 0),
      },
      markets,
    };
    cache = { at: Date.now(), body };
    return NextResponse.json(body);
  } catch (e) {
    // Serve the last good result rather than an error, marked as old.
    if (cache) return NextResponse.json({ ...(cache.body as object), stale: true });
    return NextResponse.json({ error: e instanceof Error ? hideKeys(e.message) : "stats failed" }, { status: 502 });
  }
}
