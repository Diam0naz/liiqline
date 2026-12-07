import "server-only";
/**
 * Crash odds for any asset CoinGecko prices hourly: crypto and tokenized stocks (xStocks).
 * "How often did X fall Y% within Z hours over the last year?" from hourly CoinGecko prices, with a 95% range.
 * Information only: Liqline's cover markets settle from Pyth and run on SOL, BTC and ETH (on the app page).
 */
import { historicalOdds } from "@liqline/core";
import { hourlyPrices, searchCoins } from "@liqline/data";
import { SOL_USD_FEED, assetOfFeed, fetchMarkets, listCrashMarkets, readPythFeed } from "@liqline/markets";
import { HISTORY_DAYS, HOURLY_NOTE, connection, marketValue, pmClient, type MarketValue } from "./checkup";

export interface Asset { id: string; symbol: string; name: string; kind: "crypto" | "stock" }

const CRYPTO: Asset[] = [
  { id: "solana", symbol: "SOL", name: "Solana", kind: "crypto" },
  { id: "bitcoin", symbol: "BTC", name: "Bitcoin", kind: "crypto" },
  { id: "ethereum", symbol: "ETH", name: "Ethereum", kind: "crypto" },
];

function cg() {
  const base = process.env.COINGECKO_API_BASE, key = process.env.COINGECKO_API_KEY;
  if (!base || !key) throw new Error("CoinGecko is not configured on the server");
  return { base, key };
}

let assets: { at: number; list: Promise<Asset[]> } | null = null;
/** SOL, BTC, ETH, then every tokenized stock CoinGecko lists (its search for "xstock"), refreshed daily. */
export function listAssets(): Promise<Asset[]> {
  if (assets && Date.now() - assets.at < 86_400_000) return assets.list;
  const list = searchCoins(cg(), "xstock", 86_400).then((hits) => [
    ...CRYPTO,
    ...hits.filter((h) => /-xstocks?$/.test(h.id)).map((h) => ({ id: h.id, symbol: h.symbol.toUpperCase(), name: h.name, kind: "stock" as const })),
  ]);
  assets = { at: Date.now(), list };
  list.catch(() => { assets = null; });
  return list;
}

/** Find an asset by CoinGecko id, symbol or name ("nvidia-xstock", "NVDAx", "nvidia"). */
export async function findAsset(query: string): Promise<Asset | undefined> {
  const q = query.trim().toLowerCase(), norm = (x: string) => x.toLowerCase().replace(/[^a-z0-9]/g, "");
  if (!q) return undefined;
  const list = await listAssets();
  return list.find((x) => x.id === q) ?? list.find((x) => norm(x.symbol) === norm(q)) ?? list.find((x) => norm(x.name).includes(norm(q)) || x.id.includes(norm(q)));
}

const histories = new Map<string, { at: number; prices: Promise<{ prices: number[]; fromMs: number; toMs: number }> }>();
/** Up to a year of hourly prices for one asset, cached for an hour on this instance and in Next.js' data cache. */
export function assetHistory(id: string) {
  const hit = histories.get(id);
  if (hit && Date.now() - hit.at < 3_600_000) return hit.prices;
  const hour = Math.floor(Date.now() / 3_600_000) * 3_600_000;
  const prices = hourlyPrices(cg(), HISTORY_DAYS, hour, id, 3600).then((h) => ({ prices: h.prices, fromMs: h.fromMs, toMs: h.toMs }));
  histories.set(id, { at: Date.now(), prices });
  prices.catch(() => histories.delete(id));
  if (histories.size > 40) histories.delete(histories.keys().next().value!); // keep memory bounded
  return prices;
}

export interface CrashOdds {
  asset: Asset;
  dropPct: number;
  hours: number;
  freq: number;
  low: number;
  high: number;
  hits: number;
  windows: number;
  historyDays: number;
  historyFrom: string;
  lastPrice: number;
  words: string;
  source: string;
  notes: string[];
}

const pct = (v: number) => `${(v * 100).toFixed(1)}%`;

export async function crashOdds(id: string, dropPct: number, hours: number): Promise<CrashOdds> {
  if (!(dropPct >= 1 && dropPct <= 50)) throw new Error("Pick a fall from 1% to 50%.");
  if (!(Number.isInteger(hours) && hours >= 1 && hours <= 168)) throw new Error("Pick a window from 1 to 168 hours.");
  const asset = (await listAssets()).find((a) => a.id === id);
  if (!asset) throw new Error("That asset isn't in the list.");
  const h = await assetHistory(id);
  if (h.prices.length < hours + 24 * 7) throw new Error(`CoinGecko has too little hourly history for ${asset.symbol} yet.`);
  const o = historicalOdds(h.prices, dropPct / 100, hours);
  const historyDays = Math.round((h.toMs - h.fromMs) / 86_400_000);
  const span = hours === 1 ? "an hour" : hours % 24 === 0 ? (hours === 24 ? "a day" : `${hours / 24} days`) : `${hours} hours`;
  const since = historyDays >= 360 ? "Over the last year" : `Over the ${historyDays} days CoinGecko has hourly prices for`;
  const notes = ["Hourly prices miss falls that recover within the hour, so the real rate is likely a little higher."];
  if (asset.kind === "stock") notes.push(`${asset.symbol} is a token that trades around the clock on Solana; the share behind it trades only in market hours, so nights and weekends move differently.`);
  notes.push(["solana", "bitcoin", "ethereum"].includes(asset.id) ? "This is information; Liqline's cover markets for this asset are on the app page, with the asset picked." : "This is information, not a market: Liqline runs cover markets on SOL, BTC and ETH.");
  return {
    asset, dropPct, hours, freq: o.freq, low: o.low, high: o.high, hits: o.hits, windows: o.windows,
    historyDays, historyFrom: new Date(h.fromMs).toISOString().slice(0, 10), lastPrice: h.prices[h.prices.length - 1]!,
    words: `${since}, ${asset.symbol} fell ${dropPct}% within ${span} ${o.hits === 0 ? "never" : `${pct(o.freq)} of the time (likely ${pct(o.low)}–${pct(o.high)})`}.`,
    source: `Data by CoinGecko API: hourly ${asset.symbol}/USD prices since ${new Date(h.fromMs).toISOString().slice(0, 10)}`,
    notes,
  };
}

export interface FeedMarketValue extends MarketValue { asset: string; kind: "crypto" | "stock"; price: number; priceAgeSeconds: number }

/**
 * The value check for open markets on feeds other than SOL/USD: each market's YES price next to how often its own
 * asset fell that far in that much time, from that asset's CoinGecko history.
 */
export async function feedMarketValues() {
  const conn = connection();
  const nowS = Math.floor(Date.now() / 1000);
  const open = (await listCrashMarkets(conn)).filter((c) => c.feed !== SOL_USD_FEED && !c.touched && nowS < c.endTs);
  const accounts = await fetchMarkets(pmClient(), open.map((c) => c.market));
  const values: FeedMarketValue[] = [];
  for (const feed of [...new Set(open.map((c) => c.feed))]) {
    const a = assetOfFeed(feed);
    if (!a.coingecko) continue;
    const [pyth, h] = await Promise.all([readPythFeed(conn, feed).catch(() => null), assetHistory(a.coingecko).catch(() => null)]);
    if (!pyth || !h) continue;
    open.forEach((crash, i) => {
      if (crash.feed !== feed) return;
      const account = accounts[i] ?? null;
      const name = account ? Buffer.from(account.name).toString("utf8").replace(/\0+$/, "") : "";
      const v = marketValue({ crash, account, name }, pyth.price, h.prices, nowS, a.symbol);
      if (v) values.push({ ...v, asset: a.symbol, kind: a.kind, price: pyth.price, priceAgeSeconds: nowS - pyth.publishTime });
    });
  }
  return { at: Date.now(), values, source: "Data by CoinGecko API: hourly prices for each asset, last 365 days. Live prices: Pyth (on-chain).", note: HOURLY_NOTE };
}
