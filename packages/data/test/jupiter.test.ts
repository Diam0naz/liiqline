import { describe, expect, it } from "vitest";
import { parseJupiterPosition, type JupiterRawPosition } from "../src/jupiter";

// A real API record from 4 Dec 2026 (wallet and position address left out).
const real: JupiterRawPosition = {
  side: "long", marketMint: "So11111111111111111111111111111111111111112",
  size: "3102.03", sizeUsdDelta: "3102031259", sizeTokenAmount: "46167740490",
  collateral: "182.24", collateralUsd: "182238250",
  entryPrice: "67.19", markPrice: "66.87", liquidationPrice: "63.43",
  leverage: "17.02", updatedTime: 1796361163,
};

// Real BTC and ETH records from 7 Dec 2026 (wallets and position addresses left out).
const btc: JupiterRawPosition = { side: "long", marketMint: "3NZ9JMVBmGAqocybic2c7LQCJScmgsAZ6vQqTDzcqmJh", size: "555.68", sizeUsdDelta: "555681337", sizeTokenAmount: "1170606", collateral: "115.96", collateralUsd: "115964338", entryPrice: "47469.54", markPrice: "47399.43", liquidationPrice: "37692.60", leverage: "4.79", updatedTime: 1796656864 };
const eth: JupiterRawPosition = { side: "long", marketMint: "7vfCXTUXx5WJV5JADk17DUJ4ksgau7utNKj4b963voxs", size: "1549.91", sizeUsdDelta: "1549908827", sizeTokenAmount: "106030496", collateral: "74.82", collateralUsd: "74821360", entryPrice: "1461.76", markPrice: "1454.53", liquidationPrice: "1395.14", leverage: "20.71", updatedTime: 1796662420 };

describe("parseJupiterPosition", () => {
  it("reads BTC and ETH positions in their own units (8 decimals)", () => {
    const b = parseJupiterPosition(btc), e = parseJupiterPosition(eth);
    expect(b.asset).toBe("BTC"); expect(b.size).toBeCloseTo(0.01170606, 8); expect(b.venueLiquidationPrice).toBeCloseTo(37692.6, 1);
    expect(e.asset).toBe("ETH"); expect(e.size).toBeCloseTo(1.06030496, 8); expect(e.venueLiquidationPrice).toBeCloseTo(1395.14, 2);
  });
  it("accepts cent rounding on a small collateral", () => expect(parseJupiterPosition({ ...eth, collateral: "0.42", collateralUsd: "424900" }).collateral).toBe(0.42));
  it("still refuses a collateral off by more than rounding", () => expect(() => parseJupiterPosition({ ...eth, collateral: "0.42", collateralUsd: "432000" })).toThrow(/units/));
  it("refuses a BTC record read with SOL's decimals", () => expect(() => parseJupiterPosition({ ...btc, marketMint: "So11111111111111111111111111111111111111112" })).toThrow(/disagree/));
  it("converts a real record", () => {
    const p = parseJupiterPosition(real);
    expect(p).toMatchObject({ side: "long", sizeUsd: 3102.03, entry: 67.19, mark: 66.87, collateral: 182.24, venueLiquidationPrice: 63.43 });
    expect(p.size).toBeCloseTo(46.16774049, 8);
  });
  it("refuses other markets", () => expect(() => parseJupiterPosition({ ...real, marketMint: "x" })).toThrow());
  it("refuses unknown sides", () => expect(() => parseJupiterPosition({ ...real, side: "flat" })).toThrow());
  it("refuses if collateral units change", () => expect(() => parseJupiterPosition({ ...real, collateralUsd: "182.24" })).toThrow(/units/));
  it("refuses if size units change", () => expect(() => parseJupiterPosition({ ...real, sizeTokenAmount: "46.17" })).toThrow(/disagree/));
  it("refuses non-numbers", () => expect(() => parseJupiterPosition({ ...real, liquidationPrice: "n/a" })).toThrow(/number/));
});
