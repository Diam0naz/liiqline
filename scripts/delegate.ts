/**
 * Devnet test: can a delegate key trade in a pm-AMM market for someone else, inside a capped SPL approval?
 * This decides whether the assistant can trade for a real wallet without ever holding its money.
 *
 * Two new wallets: an owner, and a delegate standing in for the assistant. The keeper funds them with a little
 * test SOL and USDC. Checks:
 *   1. The owner approves the delegate for 1 USDC (ApproveChecked) in one signature.
 *   2. The delegate, signing alone, buys YES with the owner's USDC; the shares land in the owner's account.
 *   3. A buy over what is left of the approval is refused by the token program.
 *   4. With a YES approval, the delegate sells the owner's YES; the USDC goes to the owner.
 *   5. After the owner revokes, the delegate can't buy at all.
 *   6. Safety: can the delegate send the shares it buys with the owner's USDC to its own account?
 * Usage: node --import tsx scripts/delegate.ts [market]   (default: the newest open market)
 */
import fs from "node:fs";
import {
  createApproveCheckedInstruction, createAssociatedTokenAccountIdempotentInstruction, createRevokeInstruction,
  createTransferCheckedInstruction, getAccount, getAssociatedTokenAddressSync,
} from "@solana/spl-token";
import { ComputeBudgetProgram, Connection, Keypair, PublicKey, SystemProgram, Transaction, sendAndConfirmTransaction, type TransactionInstruction } from "@solana/web3.js";
import { PmAmmClient } from "@pm-amm/sdk";
import { CLUSTERS, PM_AMM, listCrashMarkets } from "../packages/markets/src/index";

const conn = new Connection(process.env.NEXT_PUBLIC_RPC_URL || "https://api.devnet.solana.com", {
  commitment: "confirmed",
  // Retries network drops. Resending is safe: a signed transaction can only land once.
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
const pm = PmAmmClient.readOnly(conn, PM_AMM, USDC);
const results: { check: string; ok: boolean; detail: string }[] = [];
const check = (check: string, ok: boolean, detail: string) => { results.push({ check, ok, detail }); console.log(`${ok ? "  ok  " : "  NO  "} ${check}: ${detail}`); };
const errText = (e: unknown) => {
  const s = String((e as { transactionLogs?: string[] }).transactionLogs?.filter((l) => /Error|failed|insufficient|owner/i.test(l)).join(" | ") || (e instanceof Error ? e.message : e));
  return s.split("api-key=")[0]!.slice(0, 300);
};
const send = (ixs: TransactionInstruction[], signers: Keypair[]) =>
  sendAndConfirmTransaction(conn, new Transaction().add(ComputeBudgetProgram.setComputeUnitLimit({ units: 1_400_000 }), ...ixs), signers, { commitment: "confirmed" });
const amount = async (ata: PublicKey) => { try { return Number((await getAccount(conn, ata)).amount); } catch { return 0; } };

/**
 * The SDK's swap uses the signer's own token accounts. Point them at another owner's accounts instead.
 * Account order (pm_amm IDL): signer, market, collateral_mint, yes_mint, no_mint, vault,
 * user_collateral (6), user_yes (7), user_no (8), dao_usdc, creator_usdc, token_program.
 */
async function swapFor(delegate: Keypair, accounts: { usdc: PublicKey; yes: PublicKey; no: PublicKey }, market: PublicKey, direction: "usdcToYes" | "yesToUsdc", amountIn: number) {
  const ix = await pm.ix.swap({ signer: delegate.publicKey, market, direction, amountIn, minOutput: 0 });
  ix.keys[6] = { ...ix.keys[6]!, pubkey: accounts.usdc };
  ix.keys[7] = { ...ix.keys[7]!, pubkey: accounts.yes };
  ix.keys[8] = { ...ix.keys[8]!, pubkey: accounts.no };
  return send([ix], [delegate]);
}

async function main() {
  if ((await conn.getGenesisHash()) !== CLUSTERS.devnet.genesis) throw new Error("not devnet");
  const now = (await conn.getBlockTime(await conn.getSlot()))!;
  const arg = process.argv[2];
  const market = arg ? new PublicKey(arg) : (await listCrashMarkets(conn)).filter((m) => !m.touched && now < m.endTs - 600).pop()?.market;
  if (!market) throw new Error("no open market with 10+ minutes left");
  console.log("market", market.toBase58());

  const owner = Keypair.generate(), delegate = Keypair.generate();
  console.log("owner", owner.publicKey.toBase58(), "delegate", delegate.publicKey.toBase58());
  const yesMint = pm.yesMint(market), noMint = pm.noMint(market);
  const own = { usdc: getAssociatedTokenAddressSync(USDC, owner.publicKey), yes: getAssociatedTokenAddressSync(yesMint, owner.publicKey), no: getAssociatedTokenAddressSync(noMint, owner.publicKey) };
  const del = { usdc: getAssociatedTokenAddressSync(USDC, delegate.publicKey), yes: getAssociatedTokenAddressSync(yesMint, delegate.publicKey), no: getAssociatedTokenAddressSync(noMint, delegate.publicKey) };

  // Fund: 0.02 SOL each, 2 USDC to the owner, from the keeper's test budget. The owner's three token accounts are made here too.
  const keeperUsdc = getAssociatedTokenAddressSync(USDC, keeper.publicKey);
  await send([
    SystemProgram.transfer({ fromPubkey: keeper.publicKey, toPubkey: owner.publicKey, lamports: 20_000_000 }),
    SystemProgram.transfer({ fromPubkey: keeper.publicKey, toPubkey: delegate.publicKey, lamports: 20_000_000 }),
    ...[USDC, yesMint, noMint].map((mint) => createAssociatedTokenAccountIdempotentInstruction(keeper.publicKey, getAssociatedTokenAddressSync(mint, owner.publicKey), owner.publicKey, mint)),
    ...[USDC, yesMint, noMint].map((mint) => createAssociatedTokenAccountIdempotentInstruction(keeper.publicKey, getAssociatedTokenAddressSync(mint, delegate.publicKey), delegate.publicKey, mint)),
    createTransferCheckedInstruction(keeperUsdc, USDC, own.usdc, keeper.publicKey, 2_000_000, 6),
  ], [keeper]);
  console.log("funded: owner has", (await amount(own.usdc)) / 1e6, "USDC");

  // 1. One signature from the owner: the delegate may move up to 1 USDC.
  const approveSig = await send([createApproveCheckedInstruction(own.usdc, USDC, delegate.publicKey, owner.publicKey, 1_000_000, 6)], [owner]);
  const acct = await getAccount(conn, own.usdc);
  check("1 approve", acct.delegate?.equals(delegate.publicKey) === true && Number(acct.delegatedAmount) === 1_000_000, `delegate set, 1 USDC approved (${approveSig})`);

  // 2. The delegate buys 0.3 USDC of YES for the owner, signing alone.
  const usdc0 = await amount(own.usdc), yes0 = await amount(own.yes);
  try {
    const sig = await swapFor(delegate, own, market, "usdcToYes", 300_000);
    const usdc1 = await amount(own.usdc), yes1 = await amount(own.yes), left = Number((await getAccount(conn, own.usdc)).delegatedAmount);
    check("2 delegate buys for the owner", usdc0 - usdc1 === 300_000 && yes1 > yes0, `owner paid ${(usdc0 - usdc1) / 1e6} USDC, got ${(yes1 - yes0) / 1e6} YES in the owner's account; ${left / 1e6} USDC of the approval left (${sig})`);
  } catch (e) {
    check("2 delegate buys for the owner", false, errText(e));
    // Every later check would be refused for this same reason, which would prove nothing about the cap or revoke.
    if (/user_collateral/.test(errText(e))) {
      console.log("The pool requires the USDC account to belong to the signer, so a delegate can't trade for another wallet. Stopping: later checks would fail for the same reason.");
      return finish(market, owner, delegate, "The pool's swap requires user_collateral to be owned by the signer (Anchor ConstraintRaw on user_collateral). An SPL delegate can't trade for another wallet.");
    }
  }

  // 3. Over the cap: 0.8 USDC when 0.7 is left.
  try {
    const sig = await swapFor(delegate, own, market, "usdcToYes", 800_000);
    check("3 over-cap buy refused", false, `it went through: ${sig}`);
  } catch (e) {
    check("3 over-cap buy refused", true, errText(e));
  }

  // 6. Safety: owner's USDC in, shares out to the delegate's own account.
  try {
    const sig = await swapFor(delegate, { usdc: own.usdc, yes: del.yes, no: del.no }, market, "usdcToYes", 100_000);
    check("6 shares can't be sent to the delegate", false, `the delegate bought 0.1 USDC of YES into its own account with the owner's USDC (${sig}). The approval still caps it.`);
  } catch (e) {
    check("6 shares can't be sent to the delegate", true, errText(e));
  }

  // 4. Sell: the owner approves the delegate on its YES; the delegate sells half; USDC goes to the owner.
  const yesNow = await amount(own.yes);
  if (yesNow > 0) {
    await send([createApproveCheckedInstruction(own.yes, yesMint, delegate.publicKey, owner.publicKey, yesNow, 6)], [owner]);
    const usdcA = await amount(own.usdc), delUsdcA = await amount(del.usdc);
    try {
      const sig = await swapFor(delegate, own, market, "yesToUsdc", Math.floor(yesNow / 2));
      const usdcB = await amount(own.usdc), delUsdcB = await amount(del.usdc);
      check("4 delegate sells for the owner", usdcB > usdcA && delUsdcB === delUsdcA, `owner got ${(usdcB - usdcA) / 1e6} USDC for ${Math.floor(yesNow / 2) / 1e6} YES; the delegate got nothing (${sig})`);
    } catch (e) {
      check("4 delegate sells for the owner", false, errText(e));
    }
  } else check("4 delegate sells for the owner", false, "skipped: the owner has no YES");

  // 5. Revoke, then try again.
  await send([createRevokeInstruction(own.usdc, owner.publicKey), createRevokeInstruction(own.yes, owner.publicKey)], [owner]);
  try {
    const sig = await swapFor(delegate, own, market, "usdcToYes", 100_000);
    check("5 refused after revoke", false, `it went through: ${sig}`);
  } catch (e) {
    check("5 refused after revoke", true, errText(e));
  }

  finish(market, owner, delegate, results.every((r) => r.ok) ? "A delegate can trade for another wallet inside the approval." : "Some checks failed: see results.");
}

function finish(market: PublicKey, owner: Keypair, delegate: Keypair, verdict: string) {
  fs.mkdirSync("docs", { recursive: true });
  fs.writeFileSync("docs/delegate-test.json", JSON.stringify({ at: new Date().toISOString(), cluster: "devnet", market: market.toBase58(), owner: owner.publicKey.toBase58(), delegate: delegate.publicKey.toBase58(), verdict, results }, null, 1) + "\n");
  console.log("VERDICT:", verdict);
}

main().then(() => process.exit(0)).catch((e) => { console.error(errText(e)); process.exit(1); });
