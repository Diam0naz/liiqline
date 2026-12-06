/**
 * Devnet test of the cover vault: an assistant buys crash cover for an owner, inside rules the chain enforces,
 * and can never take the owner's money. Two new wallets (owner, assistant), funded by the keeper with test money.
 * Every check prints ok/NO and the record goes to docs/vault-test.json.
 * Usage: node --import tsx scripts/vault.ts [market]   (default: the newest open market)
 */
import fs from "node:fs";
import { AnchorProvider, Wallet } from "@anchor-lang/core";
import { createAssociatedTokenAccountIdempotentInstruction, createTransferCheckedInstruction, getAccount, getAssociatedTokenAddressSync } from "@solana/spl-token";
import { ComputeBudgetProgram, Connection, Keypair, PublicKey, SystemProgram, Transaction, sendAndConfirmTransaction, type TransactionInstruction } from "@solana/web3.js";
import { CLUSTERS, Liqline, listCrashMarkets, marketState, vaultPda } from "../packages/markets/src/index";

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
  const s = logs?.filter((l) => /Error|failed/i.test(l)).join(" | ") || (e instanceof Error ? e.message : String(e));
  return s.split("api-key=")[0]!.slice(0, 260);
};
const send = (ixs: TransactionInstruction[], signers: Keypair[]) =>
  sendAndConfirmTransaction(conn, new Transaction().add(ComputeBudgetProgram.setComputeUnitLimit({ units: 1_400_000 }), ...ixs), signers, { commitment: "confirmed" });
const amount = async (ata: PublicKey) => { try { return Number((await getAccount(conn, ata)).amount); } catch { return 0; } };
const usd = (raw: number) => (raw / 1e6).toFixed(6).replace(/0+$/, "").replace(/\.$/, "");

/** Run `f`; the check passes only if it fails with an error whose text matches `expect`. */
async function refused(name: string, expect: RegExp, f: () => Promise<string>) {
  try {
    const sig = await f();
    check(name, false, `it went through: ${sig}`);
  } catch (e) {
    const t = errText(e);
    check(name, expect.test(t), t);
  }
}

async function main() {
  if ((await conn.getGenesisHash()) !== CLUSTERS.devnet.genesis) throw new Error("not devnet");
  const now = (await conn.getBlockTime(await conn.getSlot()))!;
  const market = process.argv[2] ? new PublicKey(process.argv[2]) : (await listCrashMarkets(conn)).filter((m) => !m.touched && now < m.endTs - 900).pop()?.market;
  if (!market) throw new Error("no open market with 15+ minutes left");
  const priceNow = marketState((await liq.pm.fetchMarket(market))!).price;
  console.log("market", market.toBase58(), "YES price", (priceNow * 100).toFixed(1) + "%");

  const owner = Keypair.generate(), agent = Keypair.generate(), stranger = Keypair.generate();
  const v = liq.vaultAccounts(owner.publicKey, market);
  const ownerUsdc = getAssociatedTokenAddressSync(USDC, owner.publicKey), ownerYes = getAssociatedTokenAddressSync(liq.pm.yesMint(market), owner.publicKey);
  console.log("owner", owner.publicKey.toBase58(), "assistant", agent.publicKey.toBase58(), "vault", v.vault.toBase58());

  // Test money from the keeper: SOL for fees, 2 USDC for the owner.
  await send([
    ...[owner, agent, stranger].map((k) => SystemProgram.transfer({ fromPubkey: keeper.publicKey, toPubkey: k.publicKey, lamports: 30_000_000 })),
    createAssociatedTokenAccountIdempotentInstruction(keeper.publicKey, ownerUsdc, owner.publicKey, USDC),
    createTransferCheckedInstruction(getAssociatedTokenAddressSync(USDC, keeper.publicKey), USDC, ownerUsdc, keeper.publicKey, 2_000_000, 6),
  ], [keeper]);

  // 1. One signature from the owner: open the vault with rules, and deposit 1.5 USDC.
  const rules = { agent: agent.publicKey, maxPerBuy: 500_000, maxPerDay: 800_000, maxPriceBps: 5_000, expiresTs: now + 3600 };
  const openSig = await send([
    await liq.openVaultIx(owner.publicKey, rules),
    ...liq.vaultAtaIxs(owner.publicKey, owner.publicKey, market),
    createTransferCheckedInstruction(ownerUsdc, USDC, v.usdc, owner.publicKey, 1_500_000, 6),
  ], [owner]);
  check("1 owner opens and funds the vault", (await amount(v.usdc)) === 1_500_000, `rules: 0.5 USDC a buy, 0.8 a day, at most 50% a share, 1 hour; 1.5 USDC deposited (${openSig})`);

  const buy = (who: Keypair, usdcIn: number, extra: Partial<{ creatorUsdc: PublicKey }> = {}) => async () => {
    const ix = await liq.agentBuyIx(who.publicKey, owner.publicKey, market, usdcIn, 0);
    if (extra.creatorUsdc) ix.keys[12] = { ...ix.keys[12]!, pubkey: extra.creatorUsdc };
    return send([ix], [who]);
  };

  // 2. The assistant buys 0.3 USDC of cover, signing alone. USDC leaves the vault, YES lands in the vault.
  {
    const u0 = await amount(v.usdc), y0 = await amount(v.yes!), agentUsdc0 = await amount(getAssociatedTokenAddressSync(USDC, agent.publicKey));
    const sig = await buy(agent, 300_000)();
    const u1 = await amount(v.usdc), y1 = await amount(v.yes!);
    check("2 assistant buys cover into the vault", u0 - u1 === 300_000 && y1 > y0 && agentUsdc0 === 0, `vault paid ${usd(u0 - u1)} USDC and got ${usd(y1 - y0)} YES; the assistant holds nothing (${sig})`);
  }

  // 3–4. The per-buy and per-day limits.
  await refused("3 over the per-buy limit is refused", /OverPerBuy/, buy(agent, 600_000));
  const sig4 = await buy(agent, 400_000)().catch((e) => `FAILED ${errText(e)}`);
  check("4a a second buy within today's limit", !sig4.startsWith("FAILED"), `0.4 USDC, 0.7 of 0.8 spent today (${sig4})`);
  await refused("4b over the daily limit is refused", /OverPerDay/, buy(agent, 200_000));

  // 5. The price limit: the owner tightens it to 1% a share, under the market's price, so a buy must fail.
  await send([await liq.setRulesIx(owner.publicKey, { ...rules, maxPriceBps: 100, maxPerDay: 2_000_000 })], [owner]);
  await refused("5 a price over the owner's limit is refused", /PriceTooHigh/, buy(agent, 100_000));
  await send([await liq.setRulesIx(owner.publicKey, { ...rules, maxPerDay: 2_000_000 })], [owner]);

  // 6–8. Keys and accounts that aren't allowed.
  await refused("6 a stranger can't buy with the vault", /NotAgent/, buy(stranger, 100_000));
  const agentUsdc = getAssociatedTokenAddressSync(USDC, agent.publicKey);
  await send([createAssociatedTokenAccountIdempotentInstruction(agent.publicKey, agentUsdc, agent.publicKey, USDC)], [agent]);
  await refused("7 the assistant can't withdraw", /ConstraintSeeds|ConstraintHasOne|AccountNotInitialized|seeds constraint|has one/i, async () => {
    const ix = await liq.vaultWithdrawIx(agent.publicKey, v.usdc, agentUsdc, 0);
    ix.keys[1] = { ...ix.keys[1]!, pubkey: v.vault }; // point at the owner's vault
    return send([ix], [agent]);
  });
  await refused("8 the assistant can't redirect the pool's fee to itself", /Error|failed/i, buy(agent, 100_000, { creatorUsdc: agentUsdc }));

  // 9. The owner switches the assistant off; its next buy is refused.
  await send([await liq.stopAgentIx(owner.publicKey)], [owner]);
  await refused("9 after stop, the assistant can't buy", /NotAgent/, buy(agent, 100_000));

  // 10. The owner takes everything out: USDC and YES go back to the owner's own wallet.
  await send([createAssociatedTokenAccountIdempotentInstruction(owner.publicKey, ownerYes, owner.publicKey, liq.pm.yesMint(market))], [owner]);
  const vaultUsdc = await amount(v.usdc), vaultYes = await amount(v.yes!), ownU0 = await amount(ownerUsdc), ownY0 = await amount(ownerYes);
  const wSig = await send([
    await liq.vaultWithdrawIx(owner.publicKey, v.usdc, ownerUsdc, 0),
    await liq.vaultWithdrawIx(owner.publicKey, v.yes!, ownerYes, 0),
  ], [owner]);
  const ownU1 = await amount(ownerUsdc), ownY1 = await amount(ownerYes);
  check("10 owner withdraws everything", ownU1 - ownU0 === vaultUsdc && ownY1 - ownY0 === vaultYes && (await amount(v.usdc)) === 0 && (await amount(v.yes!)) === 0,
    `${usd(vaultUsdc)} USDC and ${usd(vaultYes)} YES back in the owner's wallet (${wSig})`);

  const state = await liq.fetchVault(owner.publicKey);
  fs.mkdirSync("docs", { recursive: true });
  fs.writeFileSync("docs/vault-test.json", JSON.stringify({
    at: new Date().toISOString(), cluster: "devnet", market: market.toBase58(), owner: owner.publicKey.toBase58(), assistant: agent.publicKey.toBase58(),
    vault: vaultPda(owner.publicKey).toBase58(), finalVault: state && { agent: state.agent.toBase58(), spentToday: state.spentToday }, results,
  }, null, 1) + "\n");
  console.log(results.every((r) => r.ok) ? "ALL CHECKS PASSED" : "SOME CHECKS FAILED");
}

main().then(() => process.exit(0)).catch((e) => { console.error("ERROR", errText(e)); process.exit(1); });
