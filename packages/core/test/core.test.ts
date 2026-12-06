import { describe, expect, it } from "vitest";
import * as c from "../src/index";
const long = (size: number, entry: number, collateral: number): c.Position => ({ side: "long", size, entry, collateral });
const short = (size: number, entry: number, collateral: number): c.Position => ({ side: "short", size, entry, collateral });

describe("liquidation", () => {
  it.each([
    [long(10, 100, 200), 0.05, 800 / 9.5],   // (1000-200)/(10*.95)
    [long(1, 200, 50), 0, 150],              // (200-50)/1
    [long(5, 150, 250), 0.2, 125],           // (750-250)/(5*.8)
    [short(10, 100, 200), 0.05, 1200 / 10.5],
    [short(1, 200, 50), 0, 250],
    [short(5, 150, 150), 0.2, 150],          // 900/(5*1.2)
  ])("%o m=%d", (p, m, want) => {
    const liq = c.liquidationPrice(p, m)!;
    expect(liq).toBeCloseTo(want, 9);
    expect(p.collateral + c.pnl(p, liq)).toBeCloseTo(m * p.size * liq, 9); // defining equation
  });
  it("long with full collateral has no liquidation price", () => expect(c.liquidationPrice(long(1, 100, 100), 0.05)).toBeNull());
  it("distance", () => expect(c.liquidationDistance(100, 80)).toBeCloseTo(0.2));
  it("rejects bad input", () => expect(() => c.liquidationPrice(long(0, 1, 1), 0.05)).toThrow(RangeError));
});

describe("shock", () => {
  it("survives -10%", () => expect(c.shock(long(10, 100, 200), 100, -0.1, 0.05)).toMatchObject({ pnl: -100, equity: 100, liquidated: false }));
  it("liquidated at -20%", () => expect(c.shock(long(10, 100, 200), 100, -0.2, 0.05).liquidated).toBe(true));
  it("short liquidated at +20%", () => expect(c.shock(short(10, 100, 200), 100, 0.2, 0.05).liquidated).toBe(true));
});

describe("funding", () => {
  it.each([[0.0001, 1, 0.0001], [0.0008, 8, 0.0001], [-0.0004, 4, -0.0001]])("%d over %dh", (r, h, want) => expect(c.hourlyFunding(r, h)).toBeCloseTo(want, 12));
  it("APR", () => expect(c.fundingApr(0.0001)).toBeCloseTo(0.876));
  it("long pays", () => expect(c.fundingCostPerDay(10, 100, 0.0001, "long")).toBeCloseTo(2.4));
  it("short receives", () => expect(c.fundingCostPerDay(10, 100, 0.0001, "short")).toBeCloseTo(-2.4));
  it("median", () => { expect(c.median([3, 1, 2])).toBe(2); expect(c.median([4, 1, 2, 3])).toBe(2.5); });
});

describe("touch frequency", () => {
  it("counts by hand", () => {
    // starts: 100 -> min 90 hit; 100 -> 90 hit; 90 -> 90 no; 95 -> 95 no
    const r = c.touchFrequency([100, 100, 90, 95, 96, 97], 0.1, 2);
    expect(r).toMatchObject({ windows: 4, hits: 2, freq: 0.5 });
    expect(r.independent).toMatchObject({ windows: 2, hits: 1 }); // starts 0 and 2
  });
  it("window end is included", () => expect(c.touchFrequency([100, 100, 90], 0.1, 2).hits).toBe(1));
  it("rising prices never hit", () => expect(c.touchFrequency([1, 2, 3, 4], 0.05, 2).hits).toBe(0));
  it("needs one full window", () => expect(() => c.touchFrequency([1, 2], 0.05, 2)).toThrow(RangeError));
  it("wilson 1/10", () => { const w = c.wilson(1, 10); expect(w.low).toBeCloseTo(0.0179, 4); expect(w.high).toBeCloseTo(0.4042, 4); });
  it.each([[0, 100], [0.1234, 1234], [1, 9900]])("bps %d", (f, want) => expect(c.startingBps(f)).toBe(want));
});

describe("value check", () => {
  const prices = [100, 100, 90, 95, 96, 97];
  it("odds come from the touch rate over the hours left", () => {
    const o = c.historicalOdds(prices, 0.1, 1.5); // rounds up to 2 hours
    expect(o).toMatchObject({ freq: 0.5, horizon: 2, windows: 4, hits: 2 });
    expect(o.low).toBeLessThan(0.5);
    expect(o.high).toBeGreaterThan(0.5);
  });
  it("at or past the line the odds are 1", () => expect(c.historicalOdds(prices, -0.01, 24)).toMatchObject({ freq: 1, low: 1, high: 1 }));
  it("under an hour counts as one hour", () => expect(c.historicalOdds(prices, 0.1, 0.2).horizon).toBe(1));
  it.each([[0.01, "cheap"], [0.5, "fair"], [0.99, "expensive"]] as const)("price %d is %s", (p, want) =>
    expect(c.valueVerdict(p, { low: 0.1, high: 0.9 })).toBe(want));
  it("rejects a price outside 0..1", () => expect(() => c.valueVerdict(1.2, { low: 0, high: 1 })).toThrow(RangeError));
});

describe("hedge", () => {
  it("strike", () => expect(c.strikePrice(200, 0.05)).toBe(190));
  it("covers the loss from today's price to the strike", () => expect(c.hedgeShares(long(10, 100, 200), 100, 90)).toBe(100));
  it("caps at the equity left", () => expect(c.hedgeShares(long(10, 100, 50), 100, 90)).toBe(50));
  it("ignores a loss already taken", () => expect(c.hedgeShares(long(10, 200, 1200), 100, 90)).toBe(100)); // not 1,100
  it("equity left after an earlier loss", () => expect(c.hedgeShares(long(10, 200, 1050), 100, 90)).toBe(50));
  it("counts gains since entry as equity", () => expect(c.hedgeShares(long(10, 80, 50), 100, 90)).toBe(100));
  it("nothing when SOL is already at or below the strike", () => expect(c.hedgeShares(long(10, 100, 200), 90, 95)).toBe(0));
  it("short needs no crash hedge", () => expect(c.hedgeShares(short(10, 100, 200), 100, 90)).toBe(0));
});

describe("alternatives and payoff", () => {
  it("collateral to push a long's liquidation to 80", () => {
    // need: 10*100 - 80*10*0.95 = 240; has 200 -> add 40
    const p = long(10, 100, 200);
    expect(c.collateralForLiquidationAt(p, 0.05, 80)).toBeCloseTo(40);
    expect(c.liquidationPrice({ ...p, collateral: 240 }, 0.05)).toBeCloseTo(80);
  });
  it("no extra collateral if already below", () => expect(c.collateralForLiquidationAt(long(10, 100, 500), 0.05, 80)).toBe(0));
  it("short version", () => expect(c.collateralForLiquidationAt(short(10, 100, 200), 0.05, 120)).toBeCloseTo(1260 - 1200 + 0)); // 120*10*1.05-1000=260 -> +60
  it("payoff: hedge pays below strike, loss capped at collateral", () => {
    const pts = c.payoffCurve(long(10, 100, 200), 100, 95, 50, 5, -0.3, 0.3, 7); // prices 70,80,...,130
    expect(pts.map((x) => x.price)).toEqual([70, 80, 90, 100, 110, 120, 130].map((v) => expect.closeTo(v, 9)));
    expect(pts[0]).toMatchObject({ perp: -200, hedged: -155 }); // capped loss + 50 - 5
    expect(pts[3]).toMatchObject({ perp: 0, hedged: -5 });
  });
});
