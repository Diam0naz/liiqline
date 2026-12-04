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

describe("parseJupiterPosition", () => {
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
