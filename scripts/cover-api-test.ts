/**
 * Devnet test of the paid cover-trade endpoint (x402). A new agent wallet pays for /api/paid/cover, gets an unsigned
 * buy sized to a real Jupiter Perps long, signs it with its own key and sends it, and ends up holding the YES shares.
 * Checks that the call charged exactly its price, that the shares bought are at least the promised minimum, that the
 * USDC spent matches the transaction, and that a buy that can't be built (a buyer with no USDC) costs nothing.
 * Run against a server: BASE=http://localhost:3000 (default). Record: docs/cover-api-test.json.
 */
import fs from "node:fs";
import { createAssociatedTokenAccountIdempotentInstruction, createTransferCheckedInstruction, getAccount, getAssociatedTokenAddressSync } from "@solana/spl-token";
import { Keypair, LAMPORTS_PER_SOL, PublicKey, SystemProgram, Transaction, VersionedTransaction, sendAndConfirmTransaction } from "@solana/web3.js";
import { createKeyPairSignerFromBytes } from "@solana/kit";
import { x402Client } from "@x402/core/client";
import { decodePaymentResponseHeader, wrapFetchWithPayment } from "@x402/fetch";
import { toClientSvmSigner } from "@x402/svm";
import { ExactSvmScheme } from "@x402/svm/exact/client";
import { CLUSTERS, PM_AMM, failoverConnection, rpcEndpoints } from "../packages/markets/src/index";
import { PmAmmClient } from "@pm-amm/sdk";

const BASE = process.env.BASE || "http://localhost:3000";
/** A real mainnet wallet with a SOL long on Jupiter Perps (public data, read-only). */
const POSITION_WALLET = process.env.POSITION_WALLET || "3u4UWHcbdFVCJtNyRpb8gvkLbrvrq8iGJPvBhvZxvMUD";
if (fs.existsSync(".env")) process.loadEnvFile(".env");
const { conn } = failoverConnection(rpcEndpoints(process.env, "devnet"));
const USDC = CLUSTERS.devnet.usdc;
const NETWORK = `solana:${CLUSTERS.devnet.genesis.slice(0, 32)}` as const;
const keeper = Keypair.fromSecretKey(Uint8Array.from(JSON.parse(fs.readFileSync(".keys/devnet-keeper.json", "utf8")) as number[]));
const pm = PmAmmClient.readOnly(conn, PM_AMM, USDC);
const results: { check: string; ok: boolean; detail: string }[] = [];
const check = (name: string, ok: boolean, detail: string) => { results.push({ check: name, ok, detail }); console.log(`${ok ? "  ok  " : "  NO  "} ${name}: ${detail}`); };
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
/** Raw token balance. A missing account is 0; any other failure is retried, never read as 0. */
const raw = async (owner: PublicKey, mint = USDC): Promise<number> => {
  for (let i = 0; ; i++) {
    try { return Number((await getAccount(conn, getAssociatedTokenAddressSync(mint, owner))).amount); } catch (e) {
      if ((e as Error).name === "TokenAccountNotFoundError") return 0;
      if (i >= 10) throw e;
      await sleep(2000);
    }
  }
};
async function settle(owner: PublicKey, before: number, expect: number) {
  let now = before;
  for (let i = 0; i < 15 && now !== expect; i++) { await sleep(2000); now = await raw(owner); }
  return now;
}

/** The reason x402 gives in a 402's header, if any. */
const why = (r: Response) => {
  const h = r.headers.get("payment-required");
  if (!h) return "";
  try { return `(x402: ${(JSON.parse(Buffer.from(h, "base64").toString("utf8")) as { error?: string }).error ?? "no reason given"})`; } catch { return ""; }
};

interface CoverAnswer {
  error?: string;
  position?: { asset: string; summary: string };
  cover?: { market: string; question: string; strike: number; value_check: { verdict: string } };
  transaction?: { base64: string; signer: string; usdc_in: number; expected_yes_shares: number; min_yes_shares: number; capped_by_max_usdc: boolean };
}

async function main() {
  if ((await conn.getGenesisHash()) !== CLUSTERS.devnet.genesis) throw new Error("not devnet");
  const index = await (await fetch(`${BASE}/api/paid`)).json() as { payTo: string; endpoints: { path: string; price_usd: number }[] };
  const listed = index.endpoints.find((e) => e.path === "/api/paid/cover");
  check("1 the free index lists the cover endpoint", listed?.price_usd === 0.03, listed ? `${listed.path} $${listed.price_usd}` : "missing");
  const payTo = new PublicKey(index.payTo);

  // A fresh agent: 1.1 test USDC (3 cents for the call, up to 1 USDC of cover) and a little SOL for the buy's own fee.
  // The x402 payment needs no SOL; the cover buy is the agent's own transaction, so it pays that fee.
  const agent = Keypair.generate();
  await sendAndConfirmTransaction(conn, new Transaction().add(
    SystemProgram.transfer({ fromPubkey: keeper.publicKey, toPubkey: agent.publicKey, lamports: 0.02 * LAMPORTS_PER_SOL }),
    createAssociatedTokenAccountIdempotentInstruction(keeper.publicKey, getAssociatedTokenAddressSync(USDC, agent.publicKey), agent.publicKey, USDC),
    createTransferCheckedInstruction(getAssociatedTokenAddressSync(USDC, keeper.publicKey), USDC, getAssociatedTokenAddressSync(USDC, agent.publicKey), keeper.publicKey, 1_100_000, 6),
  ), [keeper], { commitment: "finalized" });
  await sleep(15_000); // the facilitator's node can lag ours
  console.log("agent", agent.publicKey.toBase58(), "holds 1.1 test USDC and 0.02 SOL");

  const signer = toClientSvmSigner(await createKeyPairSignerFromBytes(agent.secretKey));
  const client = x402Client.fromConfig({
    schemes: [{ network: "solana:*", client: new ExactSvmScheme(signer) }],
    spendControls: { allowedAssets: [{ network: NETWORK, asset: USDC.toBase58(), maxAmountPerPayment: "50000" }] },
    policies: [(_version, reqs) => reqs.filter((r) => r.asset === USDC.toBase58())],
  });
  const pay = wrapFetchWithPayment(fetch, client);

  // 2: pay for the cover trade.
  const [a0, p0] = [await raw(agent.publicKey), await raw(payTo)];
  const res = await pay(`${BASE}/api/paid/cover?wallet=${POSITION_WALLET}&buyer=${agent.publicKey.toBase58()}&max_usdc=1`);
  const body = await res.json().catch(() => ({})) as CoverAnswer;
  const settled = res.headers.get("payment-response");
  const receipt = settled ? decodePaymentResponseHeader(settled) as { success: boolean; transaction?: string } : null;
  const a1 = await settle(agent.publicKey, a0, a0 - 30_000);
  const p1 = await raw(payTo);
  const t = body.transaction;
  check("2 paid cover trade: 3 cents, an unsigned buy for the agent to sign", res.ok && !!t && t.signer === agent.publicKey.toBase58() && a0 - a1 === 30_000 && p1 - p0 >= 30_000 && !!receipt?.success,
    res.ok ? `${body.position?.summary} Cover: ${body.cover?.question}, value ${body.cover?.value_check.verdict}; ${t?.usdc_in} USDC in for ≥ ${t?.min_yes_shares} YES (expected ${t?.expected_yes_shares})${t?.capped_by_max_usdc ? ", capped by max_usdc" : ""}; agent paid ${(a0 - a1) / 1e6} USDC; payment tx ${receipt?.transaction ?? "none"}`
      : `status ${res.status}: ${JSON.stringify(body).slice(0, 300)} ${why(res)}`);
  if (!t || !body.cover) throw new Error("no transaction to send");

  // 3: the agent signs and sends it; the YES shares arrive in its wallet.
  const tx = VersionedTransaction.deserialize(Buffer.from(t.base64, "base64"));
  tx.sign([agent]);
  const yesMint = pm.yesMint(new PublicKey(body.cover.market));
  const [u0, y0] = [await raw(agent.publicKey), await raw(agent.publicKey, yesMint)];
  const sig = await conn.sendTransaction(tx, { maxRetries: 3 });
  const conf = await conn.confirmTransaction(sig, "confirmed");
  const [u1, y1] = [await raw(agent.publicKey), await raw(agent.publicKey, yesMint)];
  check("3 the agent signed and sent it, and holds the YES shares", !conf.value.err && y1 - y0 >= Math.round(t.min_yes_shares * 1e6) - 10_000 && u0 - u1 === Math.round(t.usdc_in * 1e6),
    `tx ${sig}; ${(u0 - u1) / 1e6} USDC spent; ${(y1 - y0) / 1e6} YES received (minimum ${t.min_yes_shares})`);

  // 4: a buy that can't be built costs nothing: this buyer has no USDC.
  const empty = Keypair.generate().publicKey;
  const b0 = await raw(agent.publicKey);
  const bad = await pay(`${BASE}/api/paid/cover?wallet=${POSITION_WALLET}&buyer=${empty.toBase58()}&max_usdc=1`);
  const badBody = await bad.json().catch(() => ({})) as { error?: string };
  await sleep(8000);
  const b1 = await raw(agent.publicKey);
  check("4 a buy that can't be built costs nothing", bad.status === 422 && b1 === b0, `status ${bad.status} (${badBody.error?.slice(0, 120)}); agent balance ${b0 / 1e6} → ${b1 / 1e6}`);

  const passed = results.every((r) => r.ok);
  fs.writeFileSync("docs/cover-api-test.json", JSON.stringify({ ran: new Date().toISOString(), cluster: "devnet", base: BASE, agent: agent.publicKey.toBase58(), positionWallet: POSITION_WALLET, payTo: index.payTo, results, passed }, null, 2) + "\n");
  console.log(passed ? "ALL CHECKS PASSED" : "SOME CHECKS FAILED");
  if (!passed) process.exit(1);
}
main().catch((e) => { console.error("FAILED", e instanceof Error ? e.message : e); process.exit(1); });
