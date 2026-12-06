/**
 * Devnet test: winnings from a settled market go into the cover vault, and the owner can take them out.
 * Opens a 6-minute test market whose strike is above the live price (so a touch can be proven at once),
 * has the assistant buy YES through the vault before the touch, proves the touch, settles after the grace
 * period, claims into the vault, and withdraws to the owner. Record: docs/vault-claim-test.json.
 */
import fs from "node:fs";
import { AnchorProvider, Wallet } from "@anchor-lang/core";
import { createAssociatedTokenAccountIdempotentInstruction, createTransferCheckedInstruction, getAccount, getAssociatedTokenAddressSync } from "@solana/spl-token";
import { ComputeBudgetProgram, Connection, Keypair, PublicKey, SystemProgram, Transaction, sendAndConfirmTransaction, type TransactionInstruction } from "@solana/web3.js";
import { CLUSTERS, GRACE_SECS, Liqline, listCrashMarkets, readPythSol } from "../packages/markets/src/index";

const conn = new Connection(process.env.NEXT_PUBLIC_RPC_URL || "https://api.devnet.solana.com", {
  commitment: "confirmed",
  fetch: async (url, init) => {
    for (let i = 0; ; i++) {
      try { return await fetch(url, init); } catch (e) {
        if (i >= 8) throw e;
        await new Promise((r) => setTimeout(r, 2000));
      }
    }
  },
});
const USDC = CLUSTERS.devnet.usdc;
const keeper = Keypair.fromSecretKey(Uint8Array.from(JSON.parse(fs.readFileSync(".keys/devnet-keeper.json", "utf8")) as number[]));
const liq = new Liqline(new AnchorProvider(conn, new Wallet(keeper), { commitment: "confirmed" }), USDC);
const results: { check: string; ok: boolean; detail: string }[] = [];
const check = (name: string, ok: boolean, detail: string) => { results.push({ check: name, ok, detail }); console.log(`${ok ? "  ok  " : "  NO  "} ${name}: ${detail}`); };
const errText = (e: unknown) => {
  const logs = (e as { transactionLogs?: string[]; logs?: string[] }).transactionLogs ?? (e as { logs?: string[] }).logs;
  return (logs?.filter((l) => /Error|failed/i.test(l)).join(" | ") || (e instanceof Error ? e.message : String(e))).split("api-key=")[0]!.slice(0, 260);
};
const send = (ixs: TransactionInstruction[], signers: Keypair[]) =>
  sendAndConfirmTransaction(conn, new Transaction().add(ComputeBudgetProgram.setComputeUnitLimit({ units: 1_400_000 }), ...ixs), signers, { commitment: "confirmed" });
const amount = async (ata: PublicKey) => { try { return Number((await getAccount(conn, ata)).amount); } catch { return 0; } };
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
const chainNow = async () => (await conn.getBlockTime(await conn.getSlot()))!;

async function main() {
  if ((await conn.getGenesisHash()) !== CLUSTERS.devnet.genesis) throw new Error("not devnet");
  const owner = Keypair.generate(), agent = Keypair.generate();
  const ownerUsdc = getAssociatedTokenAddressSync(USDC, owner.publicKey);
  console.log("owner", owner.publicKey.toBase58(), "assistant", agent.publicKey.toBase58());

  // Fund, and open the vault first, so the buy can follow the market's creation within seconds.
  await send([
    ...[owner, agent].map((k) => SystemProgram.transfer({ fromPubkey: keeper.publicKey, toPubkey: k.publicKey, lamports: 30_000_000 })),
    createAssociatedTokenAccountIdempotentInstruction(keeper.publicKey, ownerUsdc, owner.publicKey, USDC),
    createTransferCheckedInstruction(getAssociatedTokenAddressSync(USDC, keeper.publicKey), USDC, ownerUsdc, keeper.publicKey, 1_000_000, 6),
  ], [keeper]);
  const now0 = await chainNow();
  const v0 = liq.vaultAccounts(owner.publicKey);
  await send([
    await liq.openVaultIx(owner.publicKey, { agent: agent.publicKey, maxPerBuy: 500_000, maxPerDay: 500_000, maxPriceBps: 9_000, expiresTs: now0 + 3600 }),
    ...liq.vaultAtaIxs(owner.publicKey, owner.publicKey),
    createTransferCheckedInstruction(ownerUsdc, USDC, v0.usdc, owner.publicKey, 1_000_000, 6),
  ], [owner]);

  // A 6-minute test market, strike 2% above the live price.
  const pyth = await readPythSol(conn);
  const endTs = (await chainNow()) + 360, strike = +(pyth.price * 1.02).toFixed(2);
  const { market } = await liq.create({ marketId: Math.floor(Math.random() * 2 ** 40) + 1, endTs, name: `Test vault claim SOL to $${strike}`, startBps: 1000, strike, seedUsdc: 10 });
  const v = liq.vaultAccounts(owner.publicKey, market);
  console.log("market", market.toBase58(), "strike", strike, "SOL", pyth.price.toFixed(2));

  // The assistant buys 0.3 USDC of YES through the vault at once (the keeper's watcher may prove the touch within a minute).
  const buySig = await send([...liq.vaultAtaIxs(agent.publicKey, owner.publicKey, market), await liq.agentBuyIx(agent.publicKey, owner.publicKey, market, 300_000, 0)], [agent]);
  const yes = await amount(v.yes!);
  check("1 assistant buys YES into the vault", yes > 0, `${yes / 1e6} YES (${buySig})`);

  // Prove the touch (the keeper's watcher may already have). Pyth on devnet publishes about every 30 s, and only
  // a price published after the market opened counts, so retry for up to 3 minutes.
  let proven = "", lastErr = "";
  for (let i = 0; i < 18 && !proven; i++) {
    try {
      proven = `by this test (${await liq.recordTouch(market)})`;
    } catch (e) {
      lastErr = errText(e);
      const crash = await listCrashMarkets(conn).then((l) => l.find((c) => c.market.equals(market))).catch(() => undefined);
      if (crash?.touched) proven = "already proven by the keeper's watcher";
      else await sleep(10_000);
    }
  }
  check("2 crash proven", proven !== "", proven || lastErr);

  // Settle after end + grace (the keeper may do it first), then claim into the vault.
  while ((await chainNow()) <= endTs + GRACE_SECS) await sleep(15_000);
  for (let i = 0; i < 10; i++) {
    const m = await liq.pm.fetchMarket(market);
    if (m?.resolved) break;
    try { await liq.resolve(market); } catch (e) { console.log("settle retry:", errText(e).slice(0, 120)); await sleep(10_000); }
  }
  const settled = await liq.pm.fetchMarket(market);
  check("3 market settled YES", !!settled?.resolved && settled.winningSide === 1, `winning side ${settled?.winningSide}`);

  const usdcBefore = await amount(v.usdc);
  let claimSig = "";
  for (let i = 0; i < 8 && !claimSig; i++) {
    try {
      claimSig = await send([await liq.vaultClaimIx(owner.publicKey, market, yes)], [agent]); // anyone may send it
    } catch (e) {
      // Rounding can leave the pool a few millionths short until the keeper tops it up (it checks every 10 minutes).
      console.log("claim retry:", errText(e).slice(0, 140));
      await sleep(60_000);
    }
  }
  const usdcAfter = await amount(v.usdc);
  check("4 winnings go into the vault", claimSig !== "" && usdcAfter - usdcBefore === yes, `${(usdcAfter - usdcBefore) / 1e6} USDC for ${yes / 1e6} YES, sent by the assistant's key (${claimSig || "no claim"})`);

  const own0 = await amount(ownerUsdc);
  const wSig = await send([await liq.vaultWithdrawIx(owner.publicKey, v.usdc, ownerUsdc, 0)], [owner]);
  const own1 = await amount(ownerUsdc);
  check("5 owner withdraws the winnings", own1 - own0 === usdcAfter, `${(own1 - own0) / 1e6} USDC to the owner's wallet (${wSig})`);

  fs.writeFileSync("docs/vault-claim-test.json", JSON.stringify({ at: new Date().toISOString(), cluster: "devnet", market: market.toBase58(), owner: owner.publicKey.toBase58(), assistant: agent.publicKey.toBase58(), vault: v.vault.toBase58(), results }, null, 1) + "\n");
  console.log(results.every((r) => r.ok) ? "ALL CHECKS PASSED" : "SOME CHECKS FAILED");
}

main().then(() => process.exit(0)).catch((e) => { console.error("ERROR", errText(e)); process.exit(1); });
