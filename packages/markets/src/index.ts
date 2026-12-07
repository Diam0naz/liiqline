/**
 * Liqline crash markets: our Anchor program on top of the pm-AMM.
 * Shared by the keeper and the web app. Only the parts with no I/O are unit-tested.
 */
import { AnchorProvider, BN, Program, type Idl } from "@anchor-lang/core";
import { createAssociatedTokenAccountIdempotentInstruction, getAssociatedTokenAddressSync, TOKEN_PROGRAM_ID } from "@solana/spl-token";
import { ComputeBudgetProgram, Connection, PublicKey, SystemProgram, SYSVAR_RENT_PUBKEY, TransactionMessage, VersionedTransaction } from "@solana/web3.js";
import { METAPLEX_PROGRAM_ID, PmAmmClient, type SwapDirection } from "@pm-amm/sdk";
import idlJson from "./liqline.idl.json";
import { CRASH_DISCRIMINATOR, FEED_DISCRIMINATOR, SOL_USD_FEED, decodeCrash, decodeFeed, decodePythPrice, pushFeedAccount, toE8, type CrashMarket, type PythPrice } from "./pure";

export const PM_AMM = new PublicKey("GV1FMGHRYBjQLaghE5fnGuYCuCcpdt3GD5xEX3TwN16y");
export const LIQLINE = new PublicKey("A6rdknGB7Xi6DyvtHJXkYttexem7JPturzeW5g82b8Dk");
/** Pyth's sponsored SOL/USD price account (same address on devnet and mainnet). */
export const PYTH_SOL_USD = new PublicKey("7UVimffxr9ow1uXYxsr4LHAcV58mLzhmwaeKvJ1pjLiE");
export const GRACE_SECS = 300;
export const CLUSTERS = {
  devnet: { usdc: new PublicKey("3WQ8hCqTNwjrh8WzE2XyoZoUrd1miPcwWfMkmFPUMEWZ"), genesis: "EtWTRABZaYq6iMfeYKouRu166VU2xqa1wcaWoxPkrZBG" },
  "mainnet-beta": { usdc: new PublicKey("EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v"), genesis: "5eykt4UsFv8P8NJdTREpY1vzqKqZKvdpKuc147dw2N9d" },
} as const;
export type Cluster = keyof typeof CLUSTERS;

export * from "./pure";
export * from "./rpc";

// ---------- chain access ----------

export const authorityPda = () => PublicKey.findProgramAddressSync([Buffer.from("authority")], LIQLINE)[0];
export const crashPda = (market: PublicKey) => PublicKey.findProgramAddressSync([Buffer.from("crash"), market.toBuffer()], LIQLINE)[0];
export const feedPda = (market: PublicKey) => PublicKey.findProgramAddressSync([Buffer.from("feed"), market.toBuffer()], LIQLINE)[0];
export const vaultPda = (owner: PublicKey) => PublicKey.findProgramAddressSync([Buffer.from("vault"), owner.toBuffer()], LIQLINE)[0];

/** The assistant's rules for a cover vault. Amounts in raw USDC (6 decimals); the default key = assistant off. */
export interface VaultRules { agent: PublicKey; maxPerBuy: number; maxPerDay: number; maxPriceBps: number; expiresTs: number }
export interface CoverVault extends VaultRules { owner: PublicKey; day: number; spentToday: number }
interface RawVault { owner: PublicKey; agent: PublicKey; maxPerBuy: BN; maxPerDay: BN; maxPriceBps: number; expiresTs: BN; day: BN; spentToday: BN }
const rulesArg = (r: VaultRules) => ({ agent: r.agent, maxPerBuy: new BN(r.maxPerBuy), maxPerDay: new BN(r.maxPerDay), maxPriceBps: r.maxPriceBps, expiresTs: new BN(r.expiresTs) });

export async function readPythSol(conn: Connection): Promise<PythPrice> {
  const a = await conn.getAccountInfo(PYTH_SOL_USD);
  if (!a) throw new Error("Pyth SOL/USD account missing");
  const p = decodePythPrice(a.data);
  if (p.feed !== SOL_USD_FEED || !p.full) throw new Error("unexpected Pyth account contents");
  return p;
}

/** Pyth's sponsored on-chain price for any feed. Throws if the account is missing or not fully verified. */
export async function readPythFeed(conn: Connection, feed: string): Promise<PythPrice> {
  const a = await conn.getAccountInfo(pushFeedAccount(feed));
  if (!a) throw new Error(`Pyth has no on-chain price account for feed ${feed.slice(0, 8)} on this cluster`);
  const p = decodePythPrice(a.data);
  if (p.feed !== feed || !p.full) throw new Error("unexpected Pyth account contents");
  return p;
}

const byType = (d: Buffer) => ({ filters: [{ memcmp: { offset: 0, bytes: d.toString("base64"), encoding: "base64" as const } }] });
/** Every market our program has created, each with the Pyth feed it settles on: two cheap calls. */
export async function listCrashMarkets(conn: Connection): Promise<CrashMarket[]> {
  const [crashes, feeds] = await Promise.all([conn.getProgramAccounts(LIQLINE, byType(CRASH_DISCRIMINATOR)), conn.getProgramAccounts(LIQLINE, byType(FEED_DISCRIMINATOR))]);
  const feedOf = new Map(feeds.map((f) => decodeFeed(f.account.data)).map((f) => [f.market.toBase58(), f.feed]));
  return crashes.map((a) => decodeCrash(a.pubkey, a.account.data)).map((c) => ({ ...c, feed: feedOf.get(c.market.toBase58()) ?? c.feed })).sort((x, y) => x.startTs - y.startTs);
}
/** Only the SOL/USD markets: what the SOL perp pages and tools work with. */
export async function listSolMarkets(conn: Connection): Promise<CrashMarket[]> {
  return (await listCrashMarkets(conn)).filter((c) => c.feed === SOL_USD_FEED);
}

/** Slippage for a buy: 1% normally, wider near the end, where the pool's liquidity shrinks fastest (see Liqline.swap). */
export function slippageFor(secondsLeft: number): number {
  return secondsLeft < 30 * 60 ? 500 : secondsLeft < 3 * 3600 ? 200 : 100;
}

/** Why a cover buy can't be built: the caller's fault or the market's state, never a server fault. */
export class CoverBuyError extends Error {}

/**
 * An unsigned buy of YES with `usdcIn` raw USDC from `buyer`, ready for the buyer to sign and send: compute budget,
 * the buyer's USDC/YES/NO accounts (created if missing), and the swap with its minimum output taken from a dry run
 * on the chain now. The blockhash is fresh, so the transaction must be signed and sent within about a minute.
 */
export async function coverBuyTransaction(conn: Connection, pm: PmAmmClient, buyer: PublicKey, market: PublicKey, usdcIn: number, slippageBps: number) {
  if (!(usdcIn > 0)) throw new CoverBuyError("nothing to spend");
  const usdc = pm.collateralMint, yesMint = pm.yesMint(market);
  const yesAta = getAssociatedTokenAddressSync(yesMint, buyer);
  const have = await conn.getTokenAccountBalance(getAssociatedTokenAddressSync(usdc, buyer)).then((b) => Number(b.value.amount)).catch(() => 0);
  if (have < usdcIn) throw new CoverBuyError(`the buyer ${buyer.toBase58()} holds ${(have / 1e6).toFixed(2)} USDC (mint ${usdc.toBase58()}) and this buy needs ${(usdcIn / 1e6).toFixed(2)}`);
  const build = async (minOutput: number) => [
    ComputeBudgetProgram.setComputeUnitLimit({ units: 1_400_000 }), // same limit as the app's swaps
    ...[usdc, yesMint, pm.noMint(market)].map((mint) => createAssociatedTokenAccountIdempotentInstruction(buyer, getAssociatedTokenAddressSync(mint, buyer), buyer, mint)),
    await pm.ix.swap({ signer: buyer, market, direction: "usdcToYes", amountIn: usdcIn, minOutput }),
  ];
  const { blockhash, lastValidBlockHeight } = await conn.getLatestBlockhash("confirmed");
  const compile = async (minOutput: number) => new VersionedTransaction(new TransactionMessage({ payerKey: buyer, recentBlockhash: blockhash, instructions: await build(minOutput) }).compileToV0Message());
  const [before, sim] = await Promise.all([
    conn.getTokenAccountBalance(yesAta).then((b) => Number(b.value.amount)).catch(() => 0),
    conn.simulateTransaction(await compile(0), { sigVerify: false, replaceRecentBlockhash: true, accounts: { encoding: "base64", addresses: [yesAta.toBase58()] } }),
  ]);
  if (sim.value.err) {
    const log = sim.value.logs?.filter((l) => l.includes("Error Message") || l.includes("failed") || l.includes("insufficient")).pop();
    throw new CoverBuyError(`the pool would refuse this buy${log ? `: ${log.replace(/^Program log: /, "")}` : ""}`);
  }
  const data = sim.value.accounts?.[0]?.data;
  const bytes = data ? Buffer.from(data[0] ?? "", "base64") : Buffer.alloc(0);
  if (bytes.length < 72) throw new Error("could not read the dry run's result");
  const expected = Number(bytes.readBigUInt64LE(64)) - before;
  if (expected <= 0) throw new CoverBuyError("the pool would pay nothing for this buy");
  const minOutput = Math.floor((expected * (10_000 - slippageBps)) / 10_000);
  const tx = await compile(minOutput);
  return { transaction: Buffer.from(tx.serialize()).toString("base64"), expectedShares: expected, minShares: minOutput, blockhash, lastValidBlockHeight, computeUnits: sim.value.unitsConsumed ?? null };
}

export class Liqline {
  readonly program: Program;
  readonly pm: PmAmmClient;
  constructor(readonly provider: AnchorProvider, readonly usdc: PublicKey) {
    this.program = new Program({ ...(idlJson as Idl), address: LIQLINE.toBase58() }, provider);
    this.pm = PmAmmClient.fromProvider(provider, PM_AMM, usdc);
  }

  /**
   * Create and seed in ONE transaction: a later first deposit breaks swaps (pm-AMM error 6015).
   * With a feed other than SOL/USD the market settles on that Pyth feed, fixed for its life.
   */
  async create(p: { marketId: number; endTs: number; name: string; startBps: number; strike: number; seedUsdc: number; feed?: string }): Promise<{ market: PublicKey; signature: string }> {
    const payer = this.provider.wallet.publicKey;
    const market = this.pm.marketPda(p.marketId);
    const args = [new BN(p.marketId), new BN(p.endTs), p.name, p.startBps, new BN(toE8(p.strike).toString())] as const;
    const onFeed = p.feed !== undefined && p.feed !== SOL_USD_FEED;
    const method = onFeed ? this.program.methods.createFeedMarket!(...args, [...Buffer.from(p.feed!, "hex")]) : this.program.methods.createMarket!(...args);
    const signature = await method
      .accountsPartial({
        ...(onFeed ? { feed: feedPda(market) } : {}),
        payer, crash: crashPda(market), authority: authorityPda(), market, collateralMint: this.usdc,
        yesMint: this.pm.yesMint(market), noMint: this.pm.noMint(market), vault: this.pm.marketVault(market),
        yesMetadata: this.pm.metadataPda(this.pm.yesMint(market)), noMetadata: this.pm.metadataPda(this.pm.noMint(market)),
        tokenMetadataProgram: METAPLEX_PROGRAM_ID, tokenProgram: TOKEN_PROGRAM_ID, pmAmm: PM_AMM,
        systemProgram: SystemProgram.programId, rent: SYSVAR_RENT_PUBKEY,
      })
      .preInstructions([ComputeBudgetProgram.setComputeUnitLimit({ units: 1_400_000 })])
      .postInstructions([await this.pm.ix.depositLiquidity({ signer: payer, market, amount: Math.round(p.seedUsdc * 1e6) })])
      .rpc();
    return { market, signature };
  }

  /** Prove a touch with a Pyth price account: by default the sponsored on-chain account for the market's feed. */
  recordTouch(market: PublicKey, feed: string = SOL_USD_FEED, priceUpdate: PublicKey = pushFeedAccount(feed)): Promise<string> {
    return this.program.methods.recordTouch!().accountsPartial({ crash: crashPda(market), priceUpdate, feed: feedPda(market) }).rpc();
  }

  /** Send the program's collected fees to the admin's USDC account (the program refuses any other). */
  withdrawFees(adminUsdc: PublicKey): Promise<string> {
    const authority = authorityPda();
    return this.program.methods.withdrawFees!()
      .accountsPartial({ authority, from: getAssociatedTokenAddressSync(this.usdc, authority, true), to: adminUsdc, tokenProgram: TOKEN_PROGRAM_ID })
      .rpc();
  }

  /**
   * What a swap would really pay right now, from a dry run on the chain (raw 6-dp units).
   * The local quote in pmamm.ts drifts when a pool is pushed near 0% or 100%; the program's own math does not.
   */
  async simulateSwap(market: PublicKey, direction: SwapDirection, amountIn: number): Promise<number> {
    const conn = this.provider.connection;
    const owner = this.provider.wallet.publicKey;
    const outMint = direction.endsWith("Usdc") ? this.usdc : direction.endsWith("Yes") ? this.pm.yesMint(market) : this.pm.noMint(market);
    const outAta = getAssociatedTokenAddressSync(outMint, owner);
    const ix = await this.pm.ix.swap({ signer: owner, market, direction, amountIn, minOutput: 0 });
    const { blockhash } = await conn.getLatestBlockhash();
    const msg = new TransactionMessage({
      payerKey: owner, recentBlockhash: blockhash,
      // The swap needs the USDC, YES and NO accounts to exist; the SDK's send creates them first, so the dry run does too.
      instructions: [
        ComputeBudgetProgram.setComputeUnitLimit({ units: 1_400_000 }),
        ...[this.usdc, this.pm.yesMint(market), this.pm.noMint(market)].map((mint) =>
          createAssociatedTokenAccountIdempotentInstruction(owner, getAssociatedTokenAddressSync(mint, owner), owner, mint)),
        ix,
      ],
    }).compileToV0Message();
    const [before, sim] = await Promise.all([
      conn.getTokenAccountBalance(outAta).then((b) => Number(b.value.amount)).catch(() => 0),
      conn.simulateTransaction(new VersionedTransaction(msg), { sigVerify: false, replaceRecentBlockhash: true, accounts: { encoding: "base64", addresses: [outAta.toBase58()] } }),
    ]);
    if (sim.value.err) {
      const log = sim.value.logs?.filter((l) => l.includes("Error Message") || l.includes("failed")).pop();
      throw new Error(`the pool would refuse this trade${log ? `: ${log.replace(/^Program log: /, "")}` : ""}`);
    }
    const data = sim.value.accounts?.[0]?.data;
    if (!data) throw new Error("could not read the dry run's result");
    // SPL token account layout: amount is a u64 at byte 64.
    // Read the u64 by hand: the browser's Buffer polyfill has no readBigUInt64LE.
    const bytes = Uint8Array.from(atob(data[0] ?? ""), (c) => c.charCodeAt(0));
    if (bytes.length < 72) throw new Error("could not read the dry run's result");
    const after = new DataView(bytes.buffer).getUint32(64, true) + new DataView(bytes.buffer).getUint32(68, true) * 2 ** 32;
    return after - before;
  }

  /**
   * Swap with the minimum output taken from a dry run just before sending, so the quote matches the program.
   * Tolerance: 1% normally, wider near the end, where the pool's liquidity (L·√(time left)) shrinks fastest
   * and the price moves within seconds even with no other trades.
   */
  async swap(market: PublicKey, direction: SwapDirection, amountIn: number, slippageBps?: number): Promise<string> {
    if (slippageBps === undefined) {
      const left = ((await this.pm.fetchMarket(market))?.endTs.toNumber() ?? 0) - Math.floor(Date.now() / 1000);
      slippageBps = left < 30 * 60 ? 500 : left < 3 * 3600 ? 200 : 100;
    }
    const out = await this.simulateSwap(market, direction, amountIn);
    if (out <= 0) throw new Error("the pool would pay nothing for this trade");
    return this.pm.send.swap(market, direction, amountIn, Math.floor((out * (10_000 - slippageBps)) / 10_000));
  }

  /**
   * Take all of this wallet's liquidity out of a market. Used by the keeper once a crash is proven:
   * the pool can't settle before its end time, and until then it would sell YES (now certain to win)
   * at the old price. With the liquidity out, every swap is refused. YES and NO holders are unaffected:
   * each pair stays backed by 1 USDC in the market's vault. Returns null if there was nothing to take.
   */
  async pullLiquidity(market: PublicKey): Promise<string | null> {
    const lp = await this.pm.fetchLpPosition(market, this.provider.wallet.publicKey);
    if (!lp || lp.shares.isZero()) return null;
    return this.pm.send.withdrawLiquidity(market, lp.shares);
  }

  // ------------------------------------------------------------ cover vault

  /** The vault's own token accounts (its address is a program address, so it is "off curve"). */
  vaultAccounts(owner: PublicKey, market?: PublicKey) {
    const vault = vaultPda(owner);
    const ata = (mint: PublicKey) => getAssociatedTokenAddressSync(mint, vault, true);
    return {
      vault,
      usdc: ata(this.usdc),
      yes: market ? ata(this.pm.yesMint(market)) : undefined,
      no: market ? ata(this.pm.noMint(market)) : undefined,
    };
  }

  /** Create the vault's token accounts for a market if missing (idempotent). Paid by `payer`. */
  vaultAtaIxs(payer: PublicKey, owner: PublicKey, market?: PublicKey) {
    const vault = vaultPda(owner);
    const mints = market ? [this.usdc, this.pm.yesMint(market), this.pm.noMint(market)] : [this.usdc];
    return mints.map((mint) => createAssociatedTokenAccountIdempotentInstruction(payer, getAssociatedTokenAddressSync(mint, vault, true), vault, mint));
  }

  openVaultIx(owner: PublicKey, rules: VaultRules) {
    return this.program.methods.openVault!(rulesArg(rules)).accountsPartial({ owner, vault: vaultPda(owner), systemProgram: SystemProgram.programId }).instruction();
  }

  setRulesIx(owner: PublicKey, rules: VaultRules) {
    return this.program.methods.setRules!(rulesArg(rules)).accountsPartial({ owner, vault: vaultPda(owner) }).instruction();
  }

  stopAgentIx(owner: PublicKey) {
    return this.program.methods.stopAgent!().accountsPartial({ owner, vault: vaultPda(owner) }).instruction();
  }

  /** The assistant's buy: `agent` signs; USDC comes from the owner's vault and YES goes back into it. */
  async agentBuyIx(agent: PublicKey, owner: PublicKey, market: PublicKey, amountIn: number, minOutput: number) {
    const v = this.vaultAccounts(owner, market);
    // The pool's own accounts for this market (its vault and fee accounts), taken from the SDK's swap builder.
    const ref = await this.pm.ix.swap({ signer: agent, market, direction: "usdcToYes", amountIn: 1, minOutput: 0 });
    return this.program.methods.agentBuy!(new BN(amountIn), new BN(minOutput)).accountsPartial({
      agent, vault: v.vault, crash: crashPda(market), market, collateralMint: this.usdc,
      yesMint: this.pm.yesMint(market), noMint: this.pm.noMint(market), poolVault: ref.keys[5]!.pubkey,
      vaultUsdc: v.usdc, vaultYes: v.yes!, vaultNo: v.no!, daoUsdc: ref.keys[9]!.pubkey, creatorUsdc: ref.keys[10]!.pubkey,
      tokenProgram: TOKEN_PROGRAM_ID, pmAmm: PM_AMM,
    }).instruction();
  }

  /** The owner takes `amount` raw units (0 = all) out of one of the vault's token accounts, to `to`. */
  vaultWithdrawIx(owner: PublicKey, from: PublicKey, to: PublicKey, amount: number) {
    return this.program.methods.vaultWithdraw!(new BN(amount)).accountsPartial({ owner, vault: vaultPda(owner), from, to, tokenProgram: TOKEN_PROGRAM_ID }).instruction();
  }

  /** Anyone may claim a settled market's winnings into the vault. `amount` = winning shares, raw. */
  async vaultClaimIx(owner: PublicKey, market: PublicKey, amount: number) {
    const v = this.vaultAccounts(owner, market);
    return this.program.methods.vaultClaim!(new BN(amount)).accountsPartial({
      vault: v.vault, market, collateralMint: this.usdc, yesMint: this.pm.yesMint(market), noMint: this.pm.noMint(market),
      poolVault: this.pm.marketVault(market), vaultYes: v.yes!, vaultNo: v.no!, vaultUsdc: v.usdc, tokenProgram: TOKEN_PROGRAM_ID, pmAmm: PM_AMM,
    }).instruction();
  }

  async fetchVault(owner: PublicKey): Promise<CoverVault | null> {
    const acc = (this.program.account as Record<string, { fetchNullable(k: PublicKey): Promise<unknown> }>).coverVault!;
    const v = (await acc.fetchNullable(vaultPda(owner))) as RawVault | null;
    return v && {
      owner: v.owner, agent: v.agent, maxPerBuy: v.maxPerBuy.toNumber(), maxPerDay: v.maxPerDay.toNumber(),
      maxPriceBps: v.maxPriceBps, expiresTs: v.expiresTs.toNumber(), day: v.day.toNumber(), spentToday: v.spentToday.toNumber(),
    };
  }

  resolve(market: PublicKey): Promise<string> {
    return this.program.methods.resolve!().accountsPartial({ crash: crashPda(market), authority: authorityPda(), market, pmAmm: PM_AMM }).rpc();
  }
}
export * from "./pmamm";
