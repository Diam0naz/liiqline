/**
 * Liqline crash markets: our Anchor program on top of the pm-AMM.
 * Shared by the keeper and the web app. Only the parts with no I/O are unit-tested.
 */
import { AnchorProvider, BN, Program, type Idl } from "@anchor-lang/core";
import { getAssociatedTokenAddressSync, TOKEN_PROGRAM_ID } from "@solana/spl-token";
import { ComputeBudgetProgram, Connection, PublicKey, SystemProgram, SYSVAR_RENT_PUBKEY } from "@solana/web3.js";
import { METAPLEX_PROGRAM_ID, PmAmmClient } from "@pm-amm/sdk";
import idlJson from "./liqline.idl.json";
import { CRASH_DISCRIMINATOR, SOL_USD_FEED, decodeCrash, decodePythPrice, toE8, type CrashMarket, type PythPrice } from "./pure";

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

// ---------- chain access ----------

export const authorityPda = () => PublicKey.findProgramAddressSync([Buffer.from("authority")], LIQLINE)[0];
export const crashPda = (market: PublicKey) => PublicKey.findProgramAddressSync([Buffer.from("crash"), market.toBuffer()], LIQLINE)[0];

export async function readPythSol(conn: Connection): Promise<PythPrice> {
  const a = await conn.getAccountInfo(PYTH_SOL_USD);
  if (!a) throw new Error("Pyth SOL/USD account missing");
  const p = decodePythPrice(a.data);
  if (p.feed !== SOL_USD_FEED || !p.full) throw new Error("unexpected Pyth account contents");
  return p;
}

/** Every market our program has created: one cheap call, filtered by account type. */
export async function listCrashMarkets(conn: Connection): Promise<CrashMarket[]> {
  const accts = await conn.getProgramAccounts(LIQLINE, { filters: [{ memcmp: { offset: 0, bytes: CRASH_DISCRIMINATOR.toString("base64"), encoding: "base64" } }] });
  return accts.map((a) => decodeCrash(a.pubkey, a.account.data)).sort((x, y) => x.startTs - y.startTs);
}

export class Liqline {
  readonly program: Program;
  readonly pm: PmAmmClient;
  constructor(readonly provider: AnchorProvider, readonly usdc: PublicKey) {
    this.program = new Program({ ...(idlJson as Idl), address: LIQLINE.toBase58() }, provider);
    this.pm = PmAmmClient.fromProvider(provider, PM_AMM, usdc);
  }

  /** Create and seed in ONE transaction: a later first deposit breaks swaps (pm-AMM error 6015). */
  async create(p: { marketId: number; endTs: number; name: string; startBps: number; strike: number; seedUsdc: number }): Promise<{ market: PublicKey; signature: string }> {
    const payer = this.provider.wallet.publicKey;
    const market = this.pm.marketPda(p.marketId);
    const signature = await this.program.methods
      .createMarket!(new BN(p.marketId), new BN(p.endTs), p.name, p.startBps, new BN(toE8(p.strike).toString()))
      .accountsPartial({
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

  recordTouch(market: PublicKey): Promise<string> {
    return this.program.methods.recordTouch!().accountsPartial({ crash: crashPda(market), priceUpdate: PYTH_SOL_USD }).rpc();
  }

  /** Send the program's collected fees to the admin's USDC account (the program refuses any other). */
  withdrawFees(adminUsdc: PublicKey): Promise<string> {
    const authority = authorityPda();
    return this.program.methods.withdrawFees!()
      .accountsPartial({ authority, from: getAssociatedTokenAddressSync(this.usdc, authority, true), to: adminUsdc, tokenProgram: TOKEN_PROGRAM_ID })
      .rpc();
  }

  resolve(market: PublicKey): Promise<string> {
    return this.program.methods.resolve!().accountsPartial({ crash: crashPda(market), authority: authorityPda(), market, pmAmm: PM_AMM }).rpc();
  }
}
export * from "./pmamm";
