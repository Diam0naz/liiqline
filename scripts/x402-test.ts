/**
 * Devnet test of the paid API for agents (x402). A new agent wallet with 0.05 test USDC and no SOL calls the paid
 * endpoints through an x402 client: it gets 402 with the price, pays, and gets the answer. Checks that each call
 * charged exactly its price, on-chain, to the payee; that a bad request costs nothing; and that the agent never
 * needed SOL (the facilitator pays the network fee). Run against a server: BASE=http://localhost:3005 (default).
 * Record: docs/x402-test.json.
 */
import fs from "node:fs";
import { createAssociatedTokenAccountIdempotentInstruction, createTransferCheckedInstruction, getAccount, getAssociatedTokenAddressSync } from "@solana/spl-token";
import { Connection, Keypair, PublicKey, Transaction, sendAndConfirmTransaction } from "@solana/web3.js";
import { createKeyPairSignerFromBytes } from "@solana/kit";
import { x402Client } from "@x402/core/client";
import { decodePaymentResponseHeader, wrapFetchWithPayment } from "@x402/fetch";
import { toClientSvmSigner } from "@x402/svm";
import { ExactSvmScheme } from "@x402/svm/exact/client";
import { CLUSTERS } from "../packages/markets/src/index";

const BASE = process.env.BASE || "http://localhost:3005";
/** The project's RPC from .env if there is one (the public devnet RPC rate-limits balance reads). */
const rpcUrl = process.env.NEXT_PUBLIC_RPC_URL || (fs.existsSync(".env") ? fs.readFileSync(".env", "utf8").split("\n").find((l) => l.startsWith("NEXT_PUBLIC_RPC_URL="))?.slice(20).trim().replace(/^["']|["']$/g, "") : "") || "https://api.devnet.solana.com";
const conn = new Connection(rpcUrl, "confirmed");
const USDC = CLUSTERS.devnet.usdc;
const NETWORK = `solana:${CLUSTERS.devnet.genesis.slice(0, 32)}` as const;
const keeper = Keypair.fromSecretKey(Uint8Array.from(JSON.parse(fs.readFileSync(".keys/devnet-keeper.json", "utf8")) as number[]));
const results: { check: string; ok: boolean; detail: string }[] = [];
const check = (name: string, ok: boolean, detail: string) => { results.push({ check: name, ok, detail }); console.log(`${ok ? "  ok  " : "  NO  "} ${name}: ${detail}`); };
/** Raw test-USDC balance. A missing account is 0; any other failure is retried, never read as 0. */
const raw = async (owner: PublicKey): Promise<number> => {
  for (let i = 0; ; i++) {
    try { return Number((await getAccount(conn, getAssociatedTokenAddressSync(USDC, owner))).amount); } catch (e) {
      if ((e as Error).name === "TokenAccountNotFoundError") return 0;
      if (i >= 10) throw e;
      await new Promise((r) => setTimeout(r, 2000));
    }
  }
};
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
/** Balances can lag the settlement by a moment; wait until it shows. */
async function balanceAfter(owner: PublicKey, before: number, expect: number) {
  let now = before;
  for (let i = 0; i < 15 && now !== expect; i++) { await sleep(2000); now = await raw(owner); }
  return now;
}

async function main() {
  if ((await conn.getGenesisHash()) !== CLUSTERS.devnet.genesis) throw new Error("not devnet");
  const index = await (await fetch(`${BASE}/api/paid`)).json() as { payTo: string; network: string; endpoints: { path: string; price_usd: number }[] };
  check("1 the free index lists the paid endpoints", index.endpoints?.length === 3 && index.network === NETWORK,
    index.endpoints.map((e) => `${e.path} $${e.price_usd}`).join(", ") + ` · pay to ${index.payTo}`);
  const payTo = new PublicKey(index.payTo);

  // A fresh agent wallet: test USDC only, no SOL at all.
  const agent = Keypair.generate();
  await sendAndConfirmTransaction(conn, new Transaction().add(
    createAssociatedTokenAccountIdempotentInstruction(keeper.publicKey, getAssociatedTokenAddressSync(USDC, agent.publicKey), agent.publicKey, USDC),
    createTransferCheckedInstruction(getAssociatedTokenAddressSync(USDC, keeper.publicKey), USDC, getAssociatedTokenAddressSync(USDC, agent.publicKey), keeper.publicKey, 50_000, 6),
  ), [keeper], { commitment: "finalized" });
  // The facilitator checks the payment against its own Solana node, which can lag ours: give it time to see the new account.
  await sleep(15_000);
  console.log("agent", agent.publicKey.toBase58(), "holds 0.05 test USDC and", await conn.getBalance(agent.publicKey), "lamports");

  const unpaid = await fetch(`${BASE}/api/paid/odds?asset=NVDAx&drop=5&hours=24`);
  const header = unpaid.headers.get("payment-required");
  const required = header ? JSON.parse(Buffer.from(header, "base64").toString("utf8")) as { accepts: { asset: string; amount: string; payTo: string }[] } : null;
  check("2 without payment the answer is 402 with the price", unpaid.status === 402 && !!required?.accepts.some((a) => a.asset === USDC.toBase58() && a.amount === "10000"),
    `status ${unpaid.status}; accepts ${required?.accepts.map((a) => `${Number(a.amount) / 1e6} of ${a.asset.slice(0, 4)}… to ${a.payTo.slice(0, 4)}…`).join(" or ")}`);

  const signer = toClientSvmSigner(await createKeyPairSignerFromBytes(agent.secretKey));
  const client = x402Client.fromConfig({
    schemes: [{ network: "solana:*", client: new ExactSvmScheme(signer) }],
    // Wallets pay only in default assets unless told otherwise; this one may pay in the app's test USDC, at most 5 cents.
    spendControls: { allowedAssets: [{ network: NETWORK, asset: USDC.toBase58(), maxAmountPerPayment: "50000" }] },
    // This agent holds only test USDC, so it pays with that rather than Circle USDC (the first option offered).
    policies: [(_version, reqs) => reqs.filter((r) => r.asset === USDC.toBase58())],
  });
  const pay = wrapFetchWithPayment(fetch, client);

  const paid = async (name: string, path: string, cents: number, look: (body: Record<string, unknown>) => [boolean, string]) => {
    const [a0, p0] = [await raw(agent.publicKey), await raw(payTo)];
    const res = await pay(`${BASE}${path}`);
    const body = await res.json().catch(() => ({})) as Record<string, unknown>;
    const settled = res.headers.get("payment-response");
    const receipt = settled ? decodePaymentResponseHeader(settled) as { success: boolean; transaction?: string } : null;
    const a1 = await balanceAfter(agent.publicKey, a0, a0 - cents * 10_000);
    const p1 = await raw(payTo);
    const [good, what] = res.ok ? look(body) : [false, JSON.stringify(body).slice(0, 200)];
    check(name, res.ok && good && a0 - a1 === cents * 10_000 && p1 - p0 >= cents * 10_000 && !!receipt?.success,
      `status ${res.status}; ${what}; agent paid ${(a0 - a1) / 1e6} USDC, payee got ${(p1 - p0) / 1e6}; tx ${receipt?.transaction ?? "none"}`);
  };

  await paid("3 paid crash odds for a tokenized stock", "/api/paid/odds?asset=NVDAx&drop=5&hours=24", 1,
    (b) => [typeof b.freq === "number", String(b.words)]);
  await paid("4 paid list of open markets with value checks", "/api/paid/markets", 1,
    (b) => [Array.isArray(b.markets), `${(b.markets as unknown[]).length} open markets`]);
  await paid("5 paid position checkup", "/api/paid/checkup?wallet=3u4UWHcbdFVCJtNyRpb8gvkLbrvrq8iGJPvBhvZxvMUD", 2,
    (b) => [Array.isArray(b.positions), `${(b.positions as unknown[]).length} SOL perp position(s)`]);

  const a0 = await raw(agent.publicKey);
  const bad = await pay(`${BASE}/api/paid/odds?asset=not-a-real-asset`);
  await sleep(8000);
  const a1 = await raw(agent.publicKey);
  check("6 a bad request costs nothing", bad.status === 400 && a1 === a0, `status ${bad.status}; agent balance ${a0 / 1e6} → ${a1 / 1e6}`);

  const lamports = await conn.getBalance(agent.publicKey);
  check("7 the agent never needed SOL", lamports === 0, `${lamports} lamports: the facilitator paid every network fee`);

  const passed = results.every((r) => r.ok);
  fs.writeFileSync("docs/x402-test.json", JSON.stringify({ ran: new Date().toISOString(), cluster: "devnet", base: BASE, agent: agent.publicKey.toBase58(), payTo: index.payTo, results, passed }, null, 2) + "\n");
  console.log(passed ? "ALL CHECKS PASSED" : "SOME CHECKS FAILED");
  if (!passed) process.exit(1);
}
main().catch((e) => { console.error("FAILED", e instanceof Error ? e.message : e); process.exit(1); });
