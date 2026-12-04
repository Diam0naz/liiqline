/** Liqline helpers with no chain I/O (unit-tested). */
import { PublicKey } from "@solana/web3.js";

export const SOL_USD_FEED = "ef0d8b6fda2ceba41da15d4095d1da392a0d2f8ed0c6c7bc0f4cfac8c280b56d";
export const CRASH_DISCRIMINATOR = Buffer.from([243, 133, 120, 125, 2, 42, 111, 202]);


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
export function marketName(strikePct: number, s0: number, strike: number, endMs: number): string {
  const e = new Date(endMs), p2 = (n: number) => String(n).padStart(2, "0");
  const name = `SOL -${strikePct}% to $${strike.toFixed(2)} by ${p2(e.getUTCMonth() + 1)}-${p2(e.getUTCDate())} ${p2(e.getUTCHours())}:${p2(e.getUTCMinutes())} UTC (from $${s0.toFixed(2)})`;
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

export interface CrashMarket { address: PublicKey; market: PublicKey; creator: PublicKey; strike: number; startTs: number; endTs: number; touched: boolean }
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
  };
}

