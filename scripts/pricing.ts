/** Real CoinGecko data -> touch frequency -> starting price for each strike. Read-only. */
import { startingBps, touchFrequency } from "../packages/core/src/index";
import { fetchSolPerps, hourlyPrices } from "../packages/data/src/index";

async function main(): Promise<void> {
  const base = process.env.COINGECKO_API_BASE, key = process.env.COINGECKO_API_KEY;
  if (!base || !key) throw new Error("CoinGecko env missing");
  const now = Date.now();
  const pc = (x: number) => (x * 100).toFixed(1) + "%";
  const h = await hourlyPrices({ base, key }, Number(process.env.LOOKBACK_DAYS || 365), now);
  console.log(`hours ${h.prices.length}, filled ${h.filled}, ${new Date(h.fromMs).toISOString()} to ${new Date(h.toMs).toISOString()}, last $${h.prices[h.prices.length - 1]}`);
  for (const s of (process.env.MARKET_STRIKES || "5,10").split(",").map(Number)) {
    const t = touchFrequency(h.prices, s / 100), i = t.independent;
    console.log(`-${s}%: ${t.hits}/${t.windows} = ${pc(t.freq)} | non-overlapping ${i.hits}/${i.windows} = ${pc(i.freq)} (95%: ${pc(i.interval.low)} to ${pc(i.interval.high)}) | start ${startingBps(t.freq)} bps`);
  }
  for (const p of await fetchSolPerps({ base, key }, now)) console.log(`${p.market} ${p.symbol} funding ${p.funding_rate}`);
}
main().catch((e) => { console.error(String(e)); process.exit(1); });
