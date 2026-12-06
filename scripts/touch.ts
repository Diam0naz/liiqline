/** Devnet test: real Pyth price -> touch -> YES, plus refusals and fee withdrawal. */
import fs from "node:fs";
import { AnchorProvider, BN, Program, Wallet, type Idl } from "@anchor-lang/core";
import { getAssociatedTokenAddressSync, TOKEN_PROGRAM_ID, createAssociatedTokenAccountIdempotentInstruction } from "@solana/spl-token";
import { ComputeBudgetProgram, Connection, Keypair, PublicKey, SystemProgram, SYSVAR_RENT_PUBKEY } from "@solana/web3.js";
import { METAPLEX_PROGRAM_ID, PmAmmClient } from "@pm-amm/sdk";
import { minOutput, quoteSwap } from "../packages/markets/src/pmamm";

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
const PM_AMM = new PublicKey("GV1FMGHRYBjQLaghE5fnGuYCuCcpdt3GD5xEX3TwN16y");
const USDC = new PublicKey("3WQ8hCqTNwjrh8WzE2XyoZoUrd1miPcwWfMkmFPUMEWZ");
/** Pyth's sponsored SOL/USD account (push oracle, shard 0). */
const PYTH_SOL = new PublicKey("7UVimffxr9ow1uXYxsr4LHAcV58mLzhmwaeKvJ1pjLiE");
const GRACE = 300;
const key = (n: string) => Keypair.fromSecretKey(Uint8Array.from(JSON.parse(fs.readFileSync(`.keys/${n}.json`, "utf8")) as number[]));
const idl = JSON.parse(fs.readFileSync("target/idl/liqline.json", "utf8")) as Idl;
const prov = (kp: Keypair) => new AnchorProvider(conn, new Wallet(kp), { commitment: "confirmed" });
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
function assert(ok: boolean, label: string): void {
  if (!ok) throw new Error(`CHECK FAILED: ${label}`);
  console.log(`  ok  ${label}`);
}
/** Must fail with the expected error; any other failure (e.g. network) is re-thrown. */
async function mustFail(label: string, want: RegExp, f: () => Promise<unknown>): Promise<void> {
  try { await f(); } catch (e) {
    if (!want.test(String(e))) throw e;
    assert(true, label); return;
  }
  assert(false, label);
}
async function bal(mint: PublicKey, owner: PublicKey): Promise<number> {
  const ata = getAssociatedTokenAddressSync(mint, owner, true);
  if (!(await conn.getAccountInfo(ata))) return 0;
  return Number((await conn.getTokenAccountBalance(ata)).value.amount);
}

async function main(): Promise<void> {
  if ((await conn.getGenesisHash()) !== "EtWTRABZaYq6iMfeYKouRu166VU2xqa1wcaWoxPkrZBG") throw new Error("RPC is not devnet");
  const keeper = key("devnet-keeper"), a = key("devnet-a"), b = key("devnet-b");
  const client = (kp: Keypair) => PmAmmClient.fromProvider(prov(kp), PM_AMM, USDC);
  const kC = client(keeper), aC = client(a);
  const prog = new Program(idl, prov(keeper)), progB = new Program(idl, prov(b));
  const pda = (...seeds: Buffer[]) => PublicKey.findProgramAddressSync(seeds, prog.programId)[0];
  const authority = pda(Buffer.from("authority"));
  const crashOf = (m: PublicKey) => pda(Buffer.from("crash"), m.toBuffer());
  const clock = async (): Promise<number> => {
    for (;;) {
      const t = await conn.getBlockTime(await conn.getSlot("confirmed"));
      if (t !== null) return t;
      await sleep(1000);
    }
  };
  const acct = async (m: PublicKey) => {
    const r = await kC.fetchMarket(m);
    if (!r) throw new Error("no market");
    return r;
  };

  const create = async (p: Program, payer: Keypair, strike: number): Promise<PublicKey> => {
    const id = Number(BigInt("0x" + Buffer.from(Keypair.generate().publicKey.toBytes().slice(0, 6)).toString("hex")));
    const market = kC.marketPda(id);
    const sig = await p.methods
      .createMarket!(new BN(id), new BN((await clock()) + 345), `Liqline touch test ${strike}`, 2000, new BN(strike).mul(new BN(100_000_000)))
      .accountsPartial({
        payer: payer.publicKey, crash: crashOf(market), authority, market, collateralMint: USDC,
        yesMint: kC.yesMint(market), noMint: kC.noMint(market), vault: kC.marketVault(market),
        yesMetadata: kC.metadataPda(kC.yesMint(market)), noMetadata: kC.metadataPda(kC.noMint(market)),
        tokenMetadataProgram: METAPLEX_PROGRAM_ID, tokenProgram: TOKEN_PROGRAM_ID, pmAmm: PM_AMM,
        systemProgram: SystemProgram.programId, rent: SYSVAR_RENT_PUBKEY,
      })
      .preInstructions([ComputeBudgetProgram.setComputeUnitLimit({ units: 1_400_000 })])
      // Seed in the same transaction: a later first deposit broke swaps (pm-AMM error 6015).
      .postInstructions([await kC.ix.depositLiquidity({ signer: payer.publicKey, market, amount: 50_000_000 })])
      .rpc();
    console.log(`  market ${market.toBase58()} strike $${strike}\n  tx ${sig}`);
    return market;
  };
  const touch = (p: Program, m: PublicKey, price = PYTH_SOL) =>
    p.methods.recordTouch!().accountsPartial({ crash: crashOf(m), priceUpdate: price, feed: pda(Buffer.from("feed"), m.toBuffer()) }).rpc();
  const resolve = (p: Program, m: PublicKey) =>
    p.methods.resolve!().accountsPartial({ crash: crashOf(m), authority, market: m, pmAmm: PM_AMM }).rpc();

  console.log("[1] create");
  await mustFail("a stranger cannot create a market", /NotAdmin/i, () => create(progB, b, 1000));
  const yesM = await create(prog, keeper, 1000);
  const noM = await create(prog, keeper, 1);

  console.log("[2] trade");
  await aC.send.swap(yesM, "usdcToYes", 5_000_000, minOutput(quoteSwap(await acct(yesM), "usdcToYes", 5_000_000), 200));
  const shares = await bal(kC.yesMint(yesM), a.publicKey);
  assert(shares > 0, `A bought ${shares / 1e6} YES`);

  console.log("[3] touch proof from real Pyth data, sent by a stranger");
  await mustFail("a fake price account is refused", /AccountOwnedByWrongProgram|3007|0xbbf/i, () => touch(progB, yesM, crashOf(noM)));
  // The on-chain price may be older than the market for a short while: wait for Pyth's next update.
  for (let i = 0; ; i++) {
    try { console.log(`  tx ${await touch(progB, yesM)}`); break; } catch (e) {
      if (!/OutsideWindow/i.test(String(e)) || i >= 20) throw e;
      if (i === 0) assert(true, "a price from before the market started is refused");
      await sleep(10_000);
    }
  }
  await mustFail("a price above the strike is refused", /NotTouched/i, async () => {
    for (let i = 0; ; i++) {
      try { return await touch(progB, noM); } catch (e) {
        if (!/OutsideWindow/i.test(String(e)) || i >= 15) throw e;
        await sleep(10_000);
      }
    }
  });

  console.log("[4] wait for end + grace");
  const end = (await acct(yesM)).endTs.toNumber(), endNo = (await acct(noM)).endTs.toNumber();
  while ((await clock()) <= end + 5) await sleep(10_000);
  await mustFail("settling during the grace period is refused", /NotExpired/i, () => resolve(progB, yesM));
  while ((await clock()) <= endNo + GRACE + 5) await sleep(10_000);
  await mustFail("a price from after the end is refused", /OutsideWindow/i, () => touch(progB, noM));

  console.log("[5] settle and claim");
  console.log(`  YES tx ${await resolve(progB, yesM)}\n  NO tx ${await resolve(progB, noM)}`);
  assert((await acct(yesM)).winningSide === 1, "touched market settled YES");
  assert((await acct(noM)).winningSide === 2, "untouched market settled NO");
  const a0 = await bal(USDC, a.publicKey);
  await aC.send.claimWinnings(yesM);
  assert((await bal(USDC, a.publicKey)) - a0 === shares, `YES winner paid ${shares / 1e6} USDC`);

  console.log("[6] fees");
  const ata = (o: PublicKey) => getAssociatedTokenAddressSync(USDC, o, true);
  const fees = await bal(USDC, authority);
  assert(fees > 0, `program holds ${fees / 1e6} USDC of fees`);
  const withdraw = (to: PublicKey) =>
    progB.methods.withdrawFees!().accountsPartial({ authority, from: ata(authority), to, tokenProgram: TOKEN_PROGRAM_ID });
  await mustFail("fees cannot go to a stranger", /BadTokenAccount/i, () => withdraw(ata(b.publicKey)).rpc());
  const k0 = await bal(USDC, keeper.publicKey);
  await withdraw(ata(keeper.publicKey))
    .preInstructions([createAssociatedTokenAccountIdempotentInstruction(b.publicKey, ata(keeper.publicKey), keeper.publicKey, USDC)])
    .rpc();
  assert((await bal(USDC, keeper.publicKey)) - k0 === fees && (await bal(USDC, authority)) === 0, "fees reached the keeper");

  for (const m of [yesM, noM]) {
    await kC.send.claimLpResiduals(m);
    await kC.send.claimWinnings(m);
  }
  console.log(`\nTOUCH TEST PASSED\nhttps://solscan.io/account/${yesM.toBase58()}?cluster=devnet`);
}
main().then(() => process.exit(0)).catch((e) => { console.error("\nTOUCH TEST FAILED\n", e); process.exit(1); });
