import { describe, expect, it } from "vitest";
import { PublicKey } from "@solana/web3.js";
import { dailyMarketId, decodeCrash, decodePythPrice, marketName, toE8, SOL_USD_FEED } from "../src/pure";

describe("helpers", () => {
  it("daily id", () => expect(dailyMarketId(new Date(Date.UTC(2026, 11, 5, 14)), 5)).toBe(2026120505));
  it("rejects bad strikes", () => expect(() => dailyMarketId(new Date(), 0)).toThrow(RangeError));
  it("strike rounds down", () => expect(toE8(63.726543219)).toBe(6372654321n));
  it("name fits 64 bytes", () => {
    const n = marketName(5, 67.08, 63.726, Date.UTC(2026, 11, 5, 14));
    expect(n).toBe("SOL -5% to $63.73 by 12-05 14:00 UTC (from $67.08)");
    expect(Buffer.byteLength(n)).toBeLessThanOrEqual(64);
  });
});

describe("decoders", () => {
  it("Pyth PriceUpdateV2 (Full)", () => {
    const d = Buffer.alloc(8 + 32 + 1 + 32 + 8 + 8 + 4 + 8);
    let o = 40;
    d[o++] = 1;
    Buffer.from(SOL_USD_FEED, "hex").copy(d, o); o += 32;
    d.writeBigInt64LE(6708298391n, o); d.writeBigUInt64LE(500000n, o + 8); d.writeInt32LE(-8, o + 16); d.writeBigInt64LE(1796383848n, o + 20);
    expect(decodePythPrice(d)).toEqual({ price: 67.08298391, conf: 0.005, publishTime: 1796383848, full: true, feed: SOL_USD_FEED });
  });
  it("CrashMarket", () => {
    const d = Buffer.alloc(97), m = PublicKey.unique(), c = PublicKey.unique();
    Buffer.from([243, 133, 120, 125, 2, 42, 111, 202]).copy(d, 0);
    m.toBuffer().copy(d, 8); c.toBuffer().copy(d, 40);
    d.writeBigUInt64LE(6372654321n, 72); d.writeBigInt64LE(100n, 80); d.writeBigInt64LE(200n, 88); d[96] = 1;
    expect(decodeCrash(PublicKey.default, d)).toMatchObject({ strike: 63.72654321, startTs: 100, endTs: 200, touched: true });
    expect(decodeCrash(PublicKey.default, d).market.equals(m)).toBe(true);
  });
  it("refuses other accounts", () => expect(() => decodeCrash(PublicKey.default, Buffer.alloc(97))).toThrow());
});
