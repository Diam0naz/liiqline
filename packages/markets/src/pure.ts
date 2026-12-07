/** Liqline helpers with no chain I/O (unit-tested). */
import { PublicKey } from "@solana/web3.js";

/**
 * Hide RPC and API keys in any text: Helius-style "?api-key=KEY" and Alchemy-style "/v2/KEY" URLs.
 * Use on every error message that can reach a screen or a log.
 */
export function hideKeys(text: string): string {
  return text.replace(/(api-key=)[^&\s"'`]+/gi, "$1***").replace(/(\/v[23]\/)[A-Za-z0-9_-]{12,}/g, "$1***");
}

export const SOL_USD_FEED = "ef0d8b6fda2ceba41da15d4095d1da392a0d2f8ed0c6c7bc0f4cfac8c280b56d";
export const CRASH_DISCRIMINATOR = Buffer.from([243, 133, 120, 125, 2, 42, 111, 202]);
export const FEED_DISCRIMINATOR = Buffer.from([211, 226, 207, 240, 105, 205, 231, 229]);

/**
 * What a market can settle on: a Pyth feed (proves the crash on-chain) and the CoinGecko id of the same asset
 * (prices the cover from history and cross-checks before settling NO). Stocks are the xStock tokens, which
 * trade around the clock on Solana; Pyth prices the token itself, every day of the week.
 */
export interface FeedAsset { symbol: string; name: string; kind: "crypto" | "stock"; feed: string; coingecko: string }
export const FEED_ASSETS: readonly FeedAsset[] = [
  { symbol: "SOL", name: "Solana", kind: "crypto", feed: SOL_USD_FEED, coingecko: "solana" },
  { symbol: "BTC", name: "Bitcoin", kind: "crypto", feed: "e62df6c8b4a85fe1a67db44dc12de5db330f7ac66b72dc658afedf0f4a415b43", coingecko: "bitcoin" },
  { symbol: "ETH", name: "Ethereum", kind: "crypto", feed: "ff61491a931112ddf1bd8147cd1b641375f79f5825126d665480874634fd0ace", coingecko: "ethereum" },
  { symbol: "NVDAx", name: "NVIDIA xStock", kind: "stock", feed: "4244d07890e4610f46bbde67de8f43a4bf8b569eebe904f136b469f148503b7f", coingecko: "nvidia-xstock" },
  { symbol: "TSLAx", name: "Tesla xStock", kind: "stock", feed: "47a156470288850a440df3a6ce85a55917b813a19bb5b31128a33a986566a362", coingecko: "tesla-xstock" },
  { symbol: "SPYx", name: "S&P 500 xStock", kind: "stock", feed: "2817b78438c769357182c04346fddaad1178c82f4048828fe0997c3c64624e14", coingecko: "sp500-xstock" },
  { symbol: "QQQx", name: "Nasdaq 100 xStock", kind: "stock", feed: "178a6f73a5aede9d0d682e86b0047c9f333ed0efe5c6537ca937565219c4054d", coingecko: "nasdaq-xstock" },
  { symbol: "AAPLx", name: "Apple xStock", kind: "stock", feed: "978e6cc68a119ce066aa830017318563a9ed04ec3a0a6439010fc11296a58675", coingecko: "apple-xstock" },
  { symbol: "MSFTx", name: "Microsoft xStock", kind: "stock", feed: "bb723a70af731ab56b9a650eb7e8ac22b7bc07ea77f8670bd1fa9a37bf6df3f5", coingecko: "microsoft-xstock" },
  { symbol: "AMZNx", name: "Amazon xStock", kind: "stock", feed: "7148fbe6e493ff2580305c92a8d7f8628c9943b11b9b253aebc24863fec290e8", coingecko: "amazon-xstock" },
  { symbol: "GOOGLx", name: "Alphabet xStock", kind: "stock", feed: "b911b0329028cd0283e4259c33809d62942bd2716a58084e5f31d64c00b5424e", coingecko: "alphabet-xstock" },
  { symbol: "METAx", name: "Meta xStock", kind: "stock", feed: "bf3e5871be3f80ab7a4d1f1fd039145179fb58569e159aee1ccd472868ea5900", coingecko: "meta-xstock" },
  { symbol: "COINx", name: "Coinbase xStock", kind: "stock", feed: "641435d5dffb5311140b480517c79986d8488d5cf08a11eec53b83ad02cab33f", coingecko: "coinbase-xstock" },
  { symbol: "MSTRx", name: "Strategy xStock", kind: "stock", feed: "53f95ba4e23ed15ea56083e2ee9a5eec48055d6f59033d4bb95f1ca2a2349c28", coingecko: "microstrategy-xstock" },
  { symbol: "HOODx", name: "Robinhood xStock", kind: "stock", feed: "dd49a9ac6df5cbfa9d8fc6371f7ae927a74d5c6763c1c01b4220d70314c647f9", coingecko: "robinhood-xstock" },
];
export const SOL_ASSET = FEED_ASSETS[0]!;
/** The registry entry for a feed id; markets on feeds outside the registry get a neutral placeholder. */
export function assetOfFeed(feed: string): FeedAsset {
  return FEED_ASSETS.find((a) => a.feed === feed) ?? { symbol: `feed ${feed.slice(0, 8)}`, name: "Unknown Pyth feed", kind: "crypto", feed, coingecko: "" };
}
/** Pyth's sponsored on-chain price account for a feed (shard 0), the same address on every cluster. */
export function pushFeedAccount(feed: string): PublicKey {
  const shard = Buffer.alloc(2);
  return PublicKey.findProgramAddressSync([shard, Buffer.from(feed, "hex")], new PublicKey("pythWSnswVUd12oZpeFP8e9CVaEqJg25g1Vtc2biRsT"))[0];
}


/** One market per day and strike, so a rerun can never create a duplicate. */
export function dailyMarketId(dayUtc: Date, strikePct: number): number {
  if (!Number.isInteger(strikePct) || strikePct < 1 || strikePct > 99) throw new RangeError("strike % must be 1..99");
  const d = dayUtc.getUTCFullYear() * 10_000 + (dayUtc.getUTCMonth() + 1) * 100 + dayUtc.getUTCDate();
  return d * 100 + strikePct;
}

/** USD with 8 decimals, rounded down: the strike never sits above the true -k% level. */
export function toE8(usd: number): bigint {
  if (!(usd > 0)) throw new RangeError("price must be > 0");
  return BigInt(Math.floor(usd * 1e8));
}
export const fromE8 = (v: bigint | number | { toString(): string }): number => Number(v.toString()) / 1e8;

/** Fits the pm-AMM's 64-byte name limit. Example: "SOL -5% to $63.73 by 12-05 14:00 UTC (from $67.08)". */
export function marketName(strikePct: number, s0: number, strike: number, endMs: number, symbol = "SOL"): string {
  const e = new Date(endMs), p2 = (n: number) => String(n).padStart(2, "0");
  const name = `${symbol} -${strikePct}% to $${strike.toFixed(2)} by ${p2(e.getUTCMonth() + 1)}-${p2(e.getUTCDate())} ${p2(e.getUTCHours())}:${p2(e.getUTCMinutes())} UTC (from $${s0.toFixed(2)})`;
  if (Buffer.byteLength(name) > 64) throw new Error("market name over 64 bytes");
  return name;
}

export interface PythPrice { price: number; conf: number; publishTime: number; full: boolean; feed: string }
/** Decode a Pyth PriceUpdateV2 account. */
export function decodePythPrice(data: Buffer): PythPrice {
  let o = 8 + 32;
  const full = data[o] === 1;
  o += full ? 1 : 2;
  const feed = data.subarray(o, o + 32).toString("hex");
  o += 32;
  const raw = data.readBigInt64LE(o), conf = data.readBigUInt64LE(o + 8), expo = data.readInt32LE(o + 16);
  const publishTime = Number(data.readBigInt64LE(o + 20));
  return { price: Number(raw) * 10 ** expo, conf: Number(conf) * 10 ** expo, publishTime, full, feed };
}

/** `feed` is the Pyth feed id (hex) the market settles on: SOL/USD unless the market has a feed record. */
export interface CrashMarket { address: PublicKey; market: PublicKey; creator: PublicKey; strike: number; startTs: number; endTs: number; touched: boolean; feed: string }
export function decodeCrash(address: PublicKey, d: Buffer): CrashMarket {
  if (!d.subarray(0, 8).equals(CRASH_DISCRIMINATOR)) throw new Error("not a CrashMarket");
  return {
    address,
    market: new PublicKey(d.subarray(8, 40)),
    creator: new PublicKey(d.subarray(40, 72)),
    strike: fromE8(d.readBigUInt64LE(72)),
    startTs: Number(d.readBigInt64LE(80)),
    endTs: Number(d.readBigInt64LE(88)),
    touched: d[96] === 1,
    feed: SOL_USD_FEED,
  };
}

/** A MarketFeed record: which market, and the Pyth feed it settles on. */
export function decodeFeed(d: Buffer): { market: PublicKey; feed: string } {
  if (!d.subarray(0, 8).equals(FEED_DISCRIMINATOR)) throw new Error("not a MarketFeed");
  return { market: new PublicKey(d.subarray(8, 40)), feed: d.subarray(40, 72).toString("hex") };
}

