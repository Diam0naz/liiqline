/**
 * Devnet test: markets on other Pyth feeds (BTC, tokenized stocks) next to SOL markets.
 * Opens three 6-minute markets whose strikes sit above the live price, so a touch can be proven at once:
 * one on BTC/USD, one on the NVDAx token feed, and an ordinary SOL/USD market. Then checks that each market
 * only accepts a price from its own feed, that a stale price is refused, that the BTC and SOL touches go
 * through, and that all three settle the right way. Record: docs/feed-test.json.
 */
import fs from "node:fs";
import { AnchorProvider, BN, Wallet } from "@anchor-lang/core";
import { TOKEN_PROGRAM_ID } from "@solana/spl-token";
import { ComputeBudgetProgram, Connection, Keypair, PublicKey, SystemProgram, SYSVAR_RENT_PUBKEY } from "@solana/web3.js";
import { METAPLEX_PROGRAM_ID } from "@pm-amm/sdk";
import {
  CLUSTERS, FEED_ASSETS, GRACE_SECS, Liqline, PM_AMM, SOL_USD_FEED, authorityPda, crashPda, feedPda, listCrashMarkets,
  pushFeedAccount, readPythFeed, toE8,
} from "../packages/markets/src/index";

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
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
/** Chain time; waits out network drops of up to about 5 minutes (the test spends most of its time waiting). */
const chainNow = async (): Promise<number> => {
  for (let i = 0; ; i++) {
    try { return (await conn.getBlockTime(await conn.getSlot()))!; } catch (e) { if (i >= 20) throw e; await sleep(15_000); }
  }
};
const asset = (symbol: string) => FEED_ASSETS.find((a) => a.symbol === symbol)!;
const newId = () => Math.floor(Math.random() * 2 ** 40) + 1;

/** Expect a refusal whose logs match `want`. */
async function refused(name: string, want: RegExp, f: () => Promise<unknown>) {
  try {
    const sig = await f();
    check(name, false, `went through: ${String(sig)}`);
  } catch (e) {
    const t = errText(e);
    check(name, want.test(t), t);
  }
}

/** A raw create_feed_market call, so the test can try a feed the client would never send. */
async function createFeedMarketRaw(feedHex: string) {
  const market = liq.pm.marketPda(newId());
  const id = new BN(0); // never reached: the program refuses first
  return liq.program.methods.createFeedMarket!(id, new BN((await chainNow()) + 360), "Test refused feed", 1000, new BN(toE8(100).toString()), [...Buffer.from(feedHex, "hex")])
    .accountsPartial({
      payer: keeper.publicKey, crash: crashPda(market), feed: feedPda(market), authority: authorityPda(), market, collateralMint: USDC,
      yesMint: liq.pm.yesMint(market), noMint: liq.pm.noMint(market), vault: liq.pm.marketVault(market),
      yesMetadata: liq.pm.metadataPda(liq.pm.yesMint(market)), noMetadata: liq.pm.metadataPda(liq.pm.noMint(market)),
      tokenMetadataProgram: METAPLEX_PROGRAM_ID, tokenProgram: TOKEN_PROGRAM_ID, pmAmm: PM_AMM,
      systemProgram: SystemProgram.programId, rent: SYSVAR_RENT_PUBKEY,
    })
    .preInstructions([ComputeBudgetProgram.setComputeUnitLimit({ units: 1_400_000 })])
    .rpc();
}

/** record_touch with any price account and any feed record, to try mismatches. */
const touchRaw = (market: PublicKey, priceUpdate: PublicKey, feedRecord: PublicKey = feedPda(market)) =>
  liq.program.methods.recordTouch!().accountsPartial({ crash: crashPda(market), priceUpdate, feed: feedRecord }).rpc();

/** Prove a touch, retrying until a price published after the market opened arrives (or the keeper proves it first). */
async function prove(market: PublicKey, feed: string): Promise<string> {
  let lastErr = "";
  for (let i = 0; i < 24; i++) {
    const crash = await listCrashMarkets(conn).then((l) => l.find((c) => c.market.equals(market))).catch(() => undefined);
    if (crash?.touched) return "by the keeper's watcher";
    try { return `by this test (${await liq.recordTouch(market, feed)})`; } catch (e) {
      lastErr = errText(e);
      if (!/OutsideWindow|NotTouched/.test(lastErr)) throw e;
    }
    await sleep(10_000);
  }
  throw new Error(`no touch after 4 minutes: ${lastErr}`);
}

async function main() {
  if ((await conn.getGenesisHash()) !== CLUSTERS.devnet.genesis) throw new Error("not devnet");
  const btc = asset("BTC"), nvda = asset("NVDAx");
  const [pBtc, pNvda, pSol] = await Promise.all([readPythFeed(conn, btc.feed), readPythFeed(conn, nvda.feed), readPythFeed(conn, SOL_USD_FEED)]);
  const now0 = await chainNow();
  console.log(`BTC ${pBtc.price.toFixed(2)} (${now0 - pBtc.publishTime}s old) · NVDAx ${pNvda.price.toFixed(2)} (${now0 - pNvda.publishTime}s old) · SOL ${pSol.price.toFixed(2)}`);

  await refused("0 a feed market can't be made on SOL/USD", /BadFeed/, () => createFeedMarketRaw(SOL_USD_FEED));

  const endTs = (await chainNow()) + 360;
  const make = (symbol: string, price: number, feed?: string) => {
    const strike = +(price * 1.02).toFixed(2);
    return liq.create({ marketId: newId(), endTs, name: `Test ${symbol} feed to $${strike}`, startBps: 1000, strike, seedUsdc: 5, feed }).then((r) => ({ ...r, strike }));
  };
  const mBtc = await make("BTC", pBtc.price, btc.feed);
  const mNvda = await make("NVDAx", pNvda.price, nvda.feed);
  const mSol = await make("SOL", pSol.price);
  console.log("markets", { btc: mBtc.market.toBase58(), nvdax: mNvda.market.toBase58(), sol: mSol.market.toBase58() });

  const listed = await listCrashMarkets(conn);
  const feedOf = (m: PublicKey) => listed.find((c) => c.market.equals(m))?.feed;
  check("1 each market records its own feed", feedOf(mBtc.market) === btc.feed && feedOf(mNvda.market) === nvda.feed && feedOf(mSol.market) === SOL_USD_FEED,
    `BTC ${feedOf(mBtc.market)?.slice(0, 8)} · NVDAx ${feedOf(mNvda.market)?.slice(0, 8)} · SOL ${feedOf(mSol.market)?.slice(0, 8)} (no record)`);

  await refused("2 a SOL price can't prove a BTC crash", /BadPrice/, () => touchRaw(mBtc.market, pushFeedAccount(SOL_USD_FEED)));
  await refused("3 a BTC price can't prove a SOL crash", /BadPrice/, () => touchRaw(mSol.market, pushFeedAccount(btc.feed)));
  await refused("4 another market's feed record is refused", /ConstraintSeeds|2006/, () => touchRaw(mBtc.market, pushFeedAccount(btc.feed), feedPda(mSol.market)));
  await refused("5 a stale NVDAx price (from before the market opened) is refused", /OutsideWindow/, () => touchRaw(mNvda.market, pushFeedAccount(nvda.feed)));

  const btcProof = await prove(mBtc.market, btc.feed);
  check("6 a fresh BTC price proves the BTC crash", true, btcProof);
  const solProof = await prove(mSol.market, SOL_USD_FEED);
  check("7 SOL markets work as before (no feed record)", true, solProof);

  const wait = endTs + GRACE_SECS + 5 - (await chainNow());
  console.log(`waiting ${wait}s for the end and grace period`);
  await sleep(Math.max(0, wait) * 1000);
  for (let i = 0; i < 12 && (await chainNow()) <= endTs + GRACE_SECS; i++) await sleep(5000);

  const settle = async (m: PublicKey) => {
    const before = await liq.pm.fetchMarket(m);
    if (!before?.resolved) await liq.resolve(m).catch(async (e) => { if (!(await liq.pm.fetchMarket(m))?.resolved) throw e; });
    return (await liq.pm.fetchMarket(m))!.winningSide;
  };
  const [wBtc, wNvda, wSol] = [await settle(mBtc.market), await settle(mNvda.market), await settle(mSol.market)];
  check("8 settled: BTC YES, NVDAx NO, SOL YES", wBtc === 1 && wNvda === 2 && wSol === 1, `winning sides ${wBtc}, ${wNvda}, ${wSol} (1 = YES, 2 = NO)`);

  const passed = results.every((r) => r.ok);
  fs.writeFileSync("docs/feed-test.json", JSON.stringify({
    ran: new Date().toISOString(), cluster: "devnet", program: liq.program.programId.toBase58(),
    markets: { btc: mBtc.market.toBase58(), nvdax: mNvda.market.toBase58(), sol: mSol.market.toBase58() },
    prices: { btc: pBtc.price, nvdax: pNvda.price, nvdaxAgeSeconds: now0 - pNvda.publishTime, sol: pSol.price },
    results, passed,
  }, null, 2) + "\n");
  console.log(passed ? "ALL CHECKS PASSED" : "SOME CHECKS FAILED");
  if (!passed) process.exit(1);
}
main().catch((e) => { console.error("FAILED", errText(e)); process.exit(1); });
