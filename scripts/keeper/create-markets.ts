/**
 * Create today's crash market for each strike, once per UTC day, at or after CREATE_HOUR_UTC.
 * Safe to rerun: the market id comes from the date and strike, so a second run finds it and stops.
 * MARKET_DURATION_SECS below 86400 is for tests: it uses a random id and ignores the hour.
 */
import { getAssociatedTokenAddressSync } from "@solana/spl-token";
import { startingBps, strikePrice, touchFrequency } from "../../packages/core/src/index";
import { hourlyPrices } from "../../packages/data/src/index";
import { dailyMarketId, marketName, readPythSol } from "../../packages/markets/src/index";
import { chainNow, log, redact, setup } from "./env";

const MAX_PRICE_AGE = 120;

async function main(): Promise<void> {
  const { cluster, conn, kp, liq } = await setup();
  const strikes = (process.env.MARKET_STRIKES || "5").split(",").map((s) => Number(s.trim()));
  const seed = Number(process.env.MARKET_SEED_USDC || 10);
  const duration = Number(process.env.MARKET_DURATION_SECS || 86_400);
  const hour = Number(process.env.CREATE_HOUR_UTC || 14);
  const lookback = Number(process.env.LOOKBACK_DAYS || 365);
  const test = duration < 86_400;
  if (!(seed >= 1) || !(duration >= 300) || !(hour >= 0 && hour < 24)) throw new Error("bad keeper settings");

  const now = await chainNow(conn);
  if (!test && new Date(now * 1000).getUTCHours() < hour) return log("skip", { reason: `before ${hour}:00 UTC` });

  const base = process.env.COINGECKO_API_BASE, key = process.env.COINGECKO_API_KEY;
  if (!base || !key) throw new Error("CoinGecko env missing");
  const history = await hourlyPrices({ base, key }, lookback, now * 1000);

  for (const k of strikes) {
    const marketId = test ? Math.floor(Math.random() * 2 ** 40) + 1 : dailyMarketId(new Date(now * 1000), k);
    const market = liq.pm.marketPda(marketId);
    if (await conn.getAccountInfo(market)) { log("skip", { reason: "already created", strike: k, market: market.toBase58() }); continue; }

    const usdc = await conn.getTokenAccountBalance(getAssociatedTokenAddressSync(liq.usdc, kp.publicKey)).then((b) => Number(b.value.uiAmount)).catch(() => 0);
    const sol = (await conn.getBalance(kp.publicKey)) / 1e9;
    if (usdc < seed || sol < 0.05) throw new Error(`keeper too low: ${usdc} USDC, ${sol} SOL`);

    const pyth = await readPythSol(conn);
    if (now - pyth.publishTime > MAX_PRICE_AGE) throw new Error(`Pyth price is ${now - pyth.publishTime}s old`);
    const touch = touchFrequency(history.prices, k / 100);
    const strike = strikePrice(pyth.price, k / 100);
    const startBps = startingBps(touch.freq);
    const endTs = now + duration;
    const name = marketName(k, pyth.price, strike, endTs * 1000);
    const { market: created, signature } = await liq.create({ marketId, endTs, name, startBps, strike, seedUsdc: seed });
    // This line is the published record of how the market was set up.
    log("created", {
      cluster, market: created.toBase58(), marketId, name, signature,
      s0: pyth.price, s0PublishTime: pyth.publishTime, s0Source: "Pyth SOL/USD (on-chain)", strikePct: k, strike, startTs: now, endTs,
      startBps, seedUsdc: seed,
      history: { source: "CoinGecko", lookbackDays: lookback, hours: history.prices.length, filledHours: history.filled, hits: touch.hits, windows: touch.windows, freq: touch.freq, nonOverlapping: touch.independent },
    });
  }
}
main().then(() => process.exit(0)).catch((e) => { log("error", { error: redact(e) }); process.exit(1); });
