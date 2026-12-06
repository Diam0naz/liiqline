/**
 * Watch Pyth's on-chain SOL/USD price and prove a touch as soon as it reaches a market's strike.
 * Once a market is touched (by us or anyone), pull the keeper's liquidity: the pool can only settle
 * after its end time, and until then it would sell YES, now certain to win, at the old price.
 * Runs for WATCH_MINUTES, then exits (the scheduler starts the next run).
 * Drops that happen while no watcher is running cannot be proven later.
 */
import { PublicKey } from "@solana/web3.js";
import { listCrashMarkets, readPythSol, type CrashMarket } from "../../packages/markets/src/index";
import { chainNow, log, redact, setup, sleep } from "./env";

async function main(): Promise<void> {
  const { conn, liq } = await setup();
  const stopAt = Date.now() + Number(process.env.WATCH_MINUTES || 50) * 60_000;
  const pollMs = Number(process.env.WATCH_POLL_MS || 5000);
  let open: CrashMarket[] = [], listedAt = 0, lastPublish = 0;
  /** Touched markets that haven't ended: the keeper's liquidity should come out of these. */
  let toPull: PublicKey[] = [];
  const pull = async () => {
    const left: PublicKey[] = [];
    for (const market of toPull) {
      try {
        const signature = await liq.pullLiquidity(market);
        if (signature) log("liquidity-pulled", { market: market.toBase58(), signature });
      } catch (e) {
        log("pull-failed", { market: market.toBase58(), error: redact(e).slice(0, 300) });
        left.push(market); // retry on the next poll
      }
    }
    toPull = left;
  };

  while (Date.now() < stopAt) {
    try {
      if (Date.now() - listedAt > 60_000) {
        const now = await chainNow(conn);
        const all = await listCrashMarkets(conn);
        open = all.filter((m) => !m.touched && now <= m.endTs);
        // pullLiquidity is a no-op once nothing is left, so re-listing these each minute is cheap.
        toPull = all.filter((m) => m.touched && now <= m.endTs).map((m) => m.market);
        listedAt = Date.now();
        log("watching", { markets: open.map((m) => ({ market: m.market.toBase58(), strike: m.strike, endTs: m.endTs })) });
      }
      if (toPull.length) await pull();
      if (open.length === 0) { await sleep(30_000); continue; }

      const p = await readPythSol(conn);
      if (p.publishTime !== lastPublish) {
        lastPublish = p.publishTime;
        for (const m of open) {
          if (p.publishTime < m.startTs || p.publishTime > m.endTs || p.price > m.strike) continue;
          try {
            const signature = await liq.recordTouch(m.market);
            log("touch", { market: m.market.toBase58(), price: p.price, strike: m.strike, publishTime: p.publishTime, signature });
            m.touched = true;
            toPull.push(m.market);
          } catch (e) {
            // The price account may have moved on between our read and the transaction; the next poll retries.
            log("touch-failed", { market: m.market.toBase58(), price: p.price, error: redact(e).slice(0, 300) });
          }
        }
        open = open.filter((m) => !m.touched);
        if (toPull.length) await pull();
      }
    } catch (e) {
      log("poll-error", { error: redact(e).slice(0, 300) });
    }
    await sleep(pollMs);
  }
}
main().then(() => process.exit(0)).catch((e) => { log("error", { error: redact(e) }); process.exit(1); });
