/** Devnet test: can the Liqline program own and resolve a pm-AMM market? */
import fs from "node:fs";
import { AnchorProvider, BN, Program, Wallet, type Idl } from "@anchor-lang/core";
import { getAssociatedTokenAddressSync, TOKEN_PROGRAM_ID } from "@solana/spl-token";
import { ComputeBudgetProgram, Connection, Keypair, PublicKey, SystemProgram, SYSVAR_RENT_PUBKEY } from "@solana/web3.js";
import { METAPLEX_PROGRAM_ID, PmAmmClient } from "@pm-amm/sdk";
import { marketState, minOutput, quoteSwap } from "../packages/markets/src/pmamm";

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
  const kC = PmAmmClient.fromProvider(prov(keeper), PM_AMM, USDC);
  const aC = PmAmmClient.fromProvider(prov(a), PM_AMM, USDC);
  const bC = PmAmmClient.fromProvider(prov(b), PM_AMM, USDC);
  const prog = new Program(idl, prov(keeper)), progB = new Program(idl, prov(b));
  const [authority] = PublicKey.findProgramAddressSync([Buffer.from("authority")], prog.programId);
  const marketId = Number(BigInt("0x" + Buffer.from(Keypair.generate().publicKey.toBytes().slice(0, 6)).toString("hex")));
  const resume = process.env.RESUME_MARKET;
  const market = resume ? new PublicKey(resume) : kC.marketPda(marketId);
  const [crash] = PublicKey.findProgramAddressSync([Buffer.from("crash"), market.toBuffer()], prog.programId);

  const acct = async () => { const m = await kC.fetchMarket(market); if (!m) throw new Error("no market"); return m; };
  if (!resume) {
  console.log("[1] program creates market");
  const now = (await conn.getBlockTime(await conn.getSlot("confirmed")))!;
  const solBefore = await conn.getBalance(keeper.publicKey);
  const create = await prog.methods.createMarket!(new BN(marketId), new BN(now + 345), "Liqline ownership test", 2000, new BN(6_000_000_000))
    .accountsPartial({
      payer: keeper.publicKey, crash, authority, market, collateralMint: USDC,
      yesMint: kC.yesMint(market), noMint: kC.noMint(market), vault: kC.marketVault(market),
      yesMetadata: kC.metadataPda(kC.yesMint(market)), noMetadata: kC.metadataPda(kC.noMint(market)),
      tokenMetadataProgram: METAPLEX_PROGRAM_ID, tokenProgram: TOKEN_PROGRAM_ID, pmAmm: PM_AMM,
      systemProgram: SystemProgram.programId, rent: SYSVAR_RENT_PUBKEY,
    }).preInstructions([ComputeBudgetProgram.setComputeUnitLimit({ units: 1_400_000 })])
    // Seed in the same transaction: pm-AMM's accrual clock starts at creation, and a later first deposit broke swaps (6015).
    .postInstructions([await kC.ix.depositLiquidity({ signer: keeper.publicKey, market, amount: 50_000_000 })]).rpc();
  console.log(`  market ${market.toBase58()}\n  tx ${create}`);
  assert((await acct()).authority.equals(authority), "market is owned by our program's address, not a wallet");
  assert((await conn.getBalance(authority)) === 0, "unused rent was returned");
  console.log(`  cost ${((solBefore - (await conn.getBalance(keeper.publicKey))) / 1e9).toFixed(5)} SOL`);

  console.log("[2] trade");
  assert(Math.abs(marketState(await acct()).price - 0.2) < 0.005, "price starts at 20%");
  const feeBefore = await bal(USDC, authority);
  const trade = async (c: PmAmmClient, kp: Keypair, dir: "usdcToYes" | "usdcToNo", mint: PublicKey) => {
    await c.send.swap(market, dir, 5_000_000, minOutput(quoteSwap(await acct(), dir, 5_000_000), 200));
    const got = await bal(mint, kp.publicKey);
    assert(got > 0, `${dir}: got ${got / 1e6} shares`);
    return got;
  };
  await trade(aC, a, "usdcToYes", kC.yesMint(market));
  await trade(bC, b, "usdcToNo", kC.noMint(market));
  console.log(`  creator fees held by program address: ${((await bal(USDC, authority)) - feeBefore) / 1e6} USDC`);

  }
  console.log("[3] cheating attempts");
  const bNo = await bal(kC.noMint(market), b.publicKey);
  const resolve = (p: Program) => p.methods.resolve!().accountsPartial({ crash, authority, market, pmAmm: PM_AMM }).rpc();
  if (!resume) await mustFail("resolving early is refused", /NotExpired|not expired/i, () => resolve(prog));

  const endTs = (await acct()).endTs.toNumber();
  for (;;) {
    const t = await conn.getBlockTime(await conn.getSlot("confirmed"));
    if (t !== null && t > endTs + 2) break;
    await sleep(15_000);
  }
  await mustFail("keeper cannot pick the result directly", /6008|0x1778|Unauthorized/i, () => kC.send.resolveMarket(market, "yes"));

  console.log("[4] a stranger (wallet B) triggers the result");
  console.log(`  tx ${await resolve(progB)}`);
  const m = await acct();
  assert(m.resolved && m.winningSide === 2, "resolved NO from stored state");
  await mustFail("resolving twice is refused", /MarketAlreadyResolved|6000|0x1770/i, () => resolve(prog));

  console.log("[5] claims");
  const b0 = await bal(USDC, b.publicKey); await bC.send.claimWinnings(market);
  assert((await bal(USDC, b.publicKey)) - b0 === bNo, `NO winner paid ${bNo / 1e6} USDC`);
  const a0 = await bal(USDC, a.publicKey); await aC.send.claimWinnings(market);
  assert((await bal(USDC, a.publicKey)) === a0, "YES loser paid 0");
  const k0 = await bal(USDC, keeper.publicKey);
  await kC.send.claimLpResiduals(market); await kC.send.claimWinnings(market);
  console.log(`  keeper got back ${((await bal(USDC, keeper.publicKey)) - k0) / 1e6} of 50 USDC`);
  console.log(`\nOWNERSHIP TEST PASSED\nhttps://solscan.io/account/${market.toBase58()}?cluster=devnet`);
}
main().then(() => process.exit(0)).catch((e) => { console.error("\nOWNERSHIP TEST FAILED\n", e); process.exit(1); });
