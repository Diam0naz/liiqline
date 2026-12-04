/**
 * Phase 0 gate (devnet only):
 * create market -> wallet A buys YES -> wallet B buys NO -> wait for expiry
 * -> resolve YES -> A claims, B's claim pays 0, keeper recovers LP.
 * Prints balances at each step and exits non-zero if any check fails.
 */
import fs from "node:fs";
import path from "node:path";
import { AnchorProvider, Wallet } from "@anchor-lang/core";
import { getAssociatedTokenAddressSync } from "@solana/spl-token";
import { Connection, Keypair, PublicKey, SystemProgram, Transaction, sendAndConfirmTransaction } from "@solana/web3.js";
import { PmAmmClient } from "@pm-amm/sdk";
import { minOutput, quoteSwap, marketState } from "../packages/markets/src/pmamm";

const RPC = process.env.NEXT_PUBLIC_RPC_URL || "https://api.devnet.solana.com";
const DEVNET_GENESIS = "EtWTRABZaYq6iMfeYKouRu166VU2xqa1wcaWoxPkrZBG";
const PROGRAM_ID = new PublicKey("GV1FMGHRYBjQLaghE5fnGuYCuCcpdt3GD5xEX3TwN16y");
const USDC_MINT = new PublicKey("3WQ8hCqTNwjrh8WzE2XyoZoUrd1miPcwWfMkmFPUMEWZ");
const FAUCET = "https://pm-amm-devnet.vercel.app/api/faucet";
const KEYS = path.join(process.cwd(), ".keys");
const SEED_USDC = 50;
const BET_RAW = 5_000_000;

const conn = new Connection(RPC, "confirmed");
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

function assert(ok: boolean, label: string): void {
  if (!ok) throw new Error(`CHECK FAILED: ${label}`);
  console.log(`  ok  ${label}`);
}

function wallet(name: string): Keypair {
  fs.mkdirSync(KEYS, { recursive: true, mode: 0o700 });
  const file = path.join(KEYS, `${name}.json`);
  if (fs.existsSync(file)) {
    return Keypair.fromSecretKey(Uint8Array.from(JSON.parse(fs.readFileSync(file, "utf8")) as number[]));
  }
  const kp = Keypair.generate();
  fs.writeFileSync(file, JSON.stringify(Array.from(kp.secretKey)), { mode: 0o600 });
  return kp;
}

/** Raw token balance; a missing account is 0, any other RPC error is thrown. */
async function bal(mint: PublicKey, owner: PublicKey): Promise<number> {
  const ata = getAssociatedTokenAddressSync(mint, owner);
  if (!(await conn.getAccountInfo(ata))) return 0;
  return Number((await conn.getTokenAccountBalance(ata)).value.amount);
}

async function fund(name: string, kp: Keypair): Promise<void> {
  if ((await bal(USDC_MINT, kp.publicKey)) >= 100_000_000) return;
  const res = await fetch(FAUCET, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ wallet: kp.publicKey.toBase58() }),
  });
  const text = await res.text();
  console.log(`  faucet ${name}: ${res.status} ${text}`);
  if (!res.ok) throw new Error(`faucet failed for ${name}`);
  const sig = (JSON.parse(text) as { signature: string }).signature;
  const bh = await conn.getLatestBlockhash();
  await conn.confirmTransaction({ signature: sig, ...bh }, "confirmed");
}

const clientFor = (kp: Keypair): PmAmmClient =>
  PmAmmClient.fromProvider(
    new AnchorProvider(conn, new Wallet(kp), { commitment: "confirmed" }), PROGRAM_ID, USDC_MINT,
  );

async function main(): Promise<void> {
  if ((await conn.getGenesisHash()) !== DEVNET_GENESIS) throw new Error("refusing to run: RPC is not devnet");

  const keeper = wallet("devnet-keeper"), a = wallet("devnet-a"), b = wallet("devnet-b");
  const people: [string, Keypair][] = [["keeper", keeper], ["A", a], ["B", b]];

  console.log("\n[0] fund");
  for (const [n, kp] of people) await fund(n, kp);
  // The faucet may not drip SOL every time: top up A and B from the keeper for fees.
  for (const kp of [a, b]) {
    if ((await conn.getBalance(kp.publicKey)) < 15_000_000) {
      await sendAndConfirmTransaction(conn, new Transaction().add(SystemProgram.transfer({
        fromPubkey: keeper.publicKey, toPubkey: kp.publicKey, lamports: 20_000_000,
      })), [keeper]);
    }
  }

  let market: PublicKey | null = null;
  const show = async (label: string): Promise<void> => {
    console.log(`  -- balances: ${label}`);
    for (const [n, kp] of people) {
      const sol = (await conn.getBalance(kp.publicKey)) / 1e9;
      const u = (await bal(USDC_MINT, kp.publicKey)) / 1e6;
      const y = market ? (await bal(keeperC.yesMint(market), kp.publicKey)) / 1e6 : 0;
      const o = market ? (await bal(keeperC.noMint(market), kp.publicKey)) / 1e6 : 0;
      console.log(`     ${n.padEnd(6)} SOL ${sol.toFixed(4)}  USDC ${u.toFixed(6)}  YES ${y.toFixed(6)}  NO ${o.toFixed(6)}`);
    }
  };
  const keeperC = clientFor(keeper), aC = clientFor(a), bC = clientFor(b);
  await show("start");

  console.log("\n[1] create market");
  const created = await keeperC.send.createMarket({
    name: `Liqline gate ${new Date().toISOString().slice(0, 16)}`,
    durationSecs: 330, initialPriceBps: 2000, depositUsdc: SEED_USDC,
  });
  market = new PublicKey(created.marketPda);
  const m: PublicKey = market;
  console.log(`  market ${created.marketPda}\n  id ${created.marketId}\n  tx ${created.signature}`);
  const acct = async () => {
    const r = await keeperC.fetchMarket(m);
    if (!r) throw new Error("market not found");
    return r;
  };
  let mk = await acct();
  assert(mk.authority.equals(keeper.publicKey), "keeper is the resolution authority");
  assert(Math.abs(marketState(mk).price - 0.2) < 0.005, `starting price is 20% (got ${marketState(mk).price.toFixed(4)})`);

  for (const [n, kp, c, dir, mint] of [
    ["A", a, aC, "usdcToYes", keeperC.yesMint(m)],
    ["B", b, bC, "usdcToNo", keeperC.noMint(m)],
  ] as const) {
    console.log(`\n[2] ${n}: ${dir} 5 USDC`);
    mk = await acct();
    const q = quoteSwap(mk, dir, BET_RAW);
    const before = await bal(USDC_MINT, kp.publicKey);
    const sig = await c.send.swap(m, dir, BET_RAW, minOutput(q, 200));
    const got = await bal(mint, kp.publicKey);
    console.log(`  quote ${(q.out / 1e6).toFixed(6)}  got ${(got / 1e6).toFixed(6)}  diff ${(((got - q.out) / q.out) * 100).toFixed(3)}%\n  tx ${sig}`);
    assert(got > 0 && before - (await bal(USDC_MINT, kp.publicKey)) === BET_RAW, `${n} paid 5 USDC and received shares`);
    console.log(`  YES price now ${(marketState(await acct()).price * 100).toFixed(2)}%`);
  }
  await show("after swaps");

  // Wait on the chain's clock, not this computer's.
  console.log("\n[3] wait for expiry");
  const endTs = (await acct()).endTs.toNumber();
  for (;;) {
    const t = await conn.getBlockTime(await conn.getSlot("confirmed"));
    if (t !== null && t > endTs + 2) break;
    await sleep(15_000);
  }

  console.log("\n[4] resolve");
  let blocked = false;
  try { await aC.send.resolveMarket(m, "yes"); } catch (e) {
    blocked = /6008|0x1778|Unauthorized/i.test(String(e));
    if (!blocked) throw e;
  }
  assert(blocked, "a wallet that is not the authority cannot resolve");
  console.log(`  tx ${await keeperC.send.resolveMarket(m, "yes")}`);
  mk = await acct();
  assert(mk.resolved && mk.winningSide === 1, "market resolved YES");

  console.log("\n[5] claim");
  const aYes = await bal(keeperC.yesMint(m), a.publicKey);
  const aBefore = await bal(USDC_MINT, a.publicKey);
  console.log(`  A tx ${await aC.send.claimWinnings(m)}`);
  const aGain = (await bal(USDC_MINT, a.publicKey)) - aBefore;
  assert(aGain === aYes, `A paid 1 USDC per YES (${aGain / 1e6})`);

  const bBefore = await bal(USDC_MINT, b.publicKey);
  console.log(`  B tx ${await bC.send.claimWinnings(m)}`);
  assert((await bal(USDC_MINT, b.publicKey)) === bBefore, "B (losing side) paid 0");

  console.log("\n[6] keeper recovers its liquidity");
  const kBefore = await bal(USDC_MINT, keeper.publicKey);
  console.log(`  residuals tx ${await keeperC.send.claimLpResiduals(m)}`);
  console.log(`  winnings tx ${await keeperC.send.claimWinnings(m)}`);
  const back = ((await bal(USDC_MINT, keeper.publicKey)) - kBefore) / 1e6;
  assert(back > 0, `keeper got back ${back.toFixed(6)} of ${SEED_USDC} USDC seed (YES won; excludes creator fees)`);
  await show("end");
  console.log(`\nGATE PASSED\nhttps://solscan.io/account/${created.marketPda}?cluster=devnet`);
}

main().catch((e) => { console.error("\nGATE FAILED\n", e); process.exit(1); });
