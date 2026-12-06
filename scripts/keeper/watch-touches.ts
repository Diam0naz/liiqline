/**
 * Watch Pyth's on-chain price for each open market's feed (SOL/USD, or the market's own) and prove a touch
 * as soon as it reaches the strike. Markets on other feeds need the whole confidence band at the strike.
 * Once a market is touched (by us or anyone), pull the keeper's liquidity: the pool can only settle
 * after its end time, and until then it would sell YES, now certain to win, at the old price.
 * Runs for WATCH_MINUTES, then exits (the scheduler starts the next run).
 * Drops that happen while no watcher is running cannot be proven later.
 */
import { PublicKey } from "@solana/web3.js";
import { SOL_USD_FEED, assetOfFeed, listCrashMarkets, readPythFeed, type CrashMarket, type PythPrice } from "../../packages/markets/src/index";
import { chainNow, log, redact, setup, sleep } from "./env";

async function main(): Promise<void> {
  const { conn, liq } = await setup();
  const stopAt = Date.now() + Number(process.env.WATCH_MINUTES || 50) * 60_000;
  const pollMs = Number(process.env.WATCH_POLL_MS || 5000);
  let open: CrashMarket[] = [], listedAt = 0;
  const lastPublish = new Map<string, number>(), staleLogged = new Map<string, number>();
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
        log("watching", { markets: open.map((m) => ({ market: m.market.toBase58(), asset: assetOfFeed(m.feed).symbol, strike: m.strike, endTs: m.endTs })) });
      }
      if (toPull.length) await pull();
      if (open.length === 0) { await sleep(30_000); continue; }

      const feeds = [...new Set(open.map((m) => m.feed))];
      const prices = new Map<string, PythPrice>();
      for (const feed of feeds) {
        try {
          const p = await readPythFeed(conn, feed);
          if (p.publishTime !== lastPublish.get(feed)) { lastPublish.set(feed, p.publishTime); prices.set(feed, p); }
          // A feed whose on-chain account has stopped updating can't prove anything; say so every 10 minutes.
          if (Date.now() / 1000 - p.publishTime > 600 && Date.now() - (staleLogged.get(feed) ?? 0) > 600_000) {
            staleLogged.set(feed, Date.now());
            log("feed-stale", { asset: assetOfFeed(feed).symbol, ageSeconds: Math.round(Date.now() / 1000 - p.publishTime) });
          }
        } catch (e) {
          log("feed-error", { asset: assetOfFeed(feed).symbol, error: redact(e).slice(0, 200) });
        }
      }
      if (prices.size) {
        for (const m of open) {
          const p = prices.get(m.feed);
          if (!p) continue;
          const high = m.feed === SOL_USD_FEED ? p.price : p.price + p.conf; // what the program compares
          if (p.publishTime < m.startTs || p.publishTime > m.endTs || high > m.strike) continue;
          try {
            const signature = await liq.recordTouch(m.market, m.feed);
            log("touch", { market: m.market.toBase58(), asset: assetOfFeed(m.feed).symbol, price: p.price, conf: p.conf, strike: m.strike, publishTime: p.publishTime, signature });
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
