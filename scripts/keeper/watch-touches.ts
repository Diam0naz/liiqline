/**
 * Watch Pyth's on-chain SOL/USD price and prove a touch as soon as it reaches a market's strike.
 * Runs for WATCH_MINUTES, then exits (the scheduler starts the next run).
 * Drops that happen while no watcher is running cannot be proven later.
 */
import { listCrashMarkets, readPythSol, type CrashMarket } from "../../packages/markets/src/index";
import { chainNow, log, redact, setup, sleep } from "./env";

async function main(): Promise<void> {
  const { conn, liq } = await setup();
  const stopAt = Date.now() + Number(process.env.WATCH_MINUTES || 50) * 60_000;
  const pollMs = Number(process.env.WATCH_POLL_MS || 5000);
  let open: CrashMarket[] = [], listedAt = 0, lastPublish = 0;

  while (Date.now() < stopAt) {
    try {
      if (Date.now() - listedAt > 60_000) {
        const now = await chainNow(conn);
        open = (await listCrashMarkets(conn)).filter((m) => !m.touched && now <= m.endTs);
        listedAt = Date.now();
        log("watching", { markets: open.map((m) => ({ market: m.market.toBase58(), strike: m.strike, endTs: m.endTs })) });
      }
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
          } catch (e) {
            // The price account may have moved on between our read and the transaction; the next poll retries.
            log("touch-failed", { market: m.market.toBase58(), price: p.price, error: redact(e).slice(0, 300) });
          }
        }
        open = open.filter((m) => !m.touched);
      }
    } catch (e) {
      log("poll-error", { error: redact(e).slice(0, 300) });
    }
    await sleep(pollMs);
  }
}
main().then(() => process.exit(0)).catch((e) => { log("error", { error: redact(e) }); process.exit(1); });
