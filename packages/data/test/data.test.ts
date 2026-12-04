import { describe, expect, it } from "vitest";
import { hourlyGrid, solPerps, type PerpTicker } from "../src/index";

const H = 3_600_000;
describe("hourlyGrid", () => {
  it("keeps the last point per hour, in order", () => expect(hourlyGrid([[H + 5, 2], [0, 1], [H + 9, 3]]).prices).toEqual([1, 3]));
  it("fills small gaps and counts them", () => expect(hourlyGrid([[0, 1], [3 * H, 4]])).toMatchObject({ prices: [1, 1, 1, 4], filled: 2 }));
  it("refuses large gaps", () => expect(() => hourlyGrid([[0, 1], [9 * H, 2]])).toThrow(RangeError));
  it("refuses bad prices", () => expect(() => hourlyGrid([[0, 0]])).toThrow(RangeError));
});

it("solPerps drops other coins, dated futures and stale tickers", () => {
  const t = (o: Partial<PerpTicker>): PerpTicker => ({
    market: "m", symbol: "s", price: "1", index_id: "SOL", contract_type: "perpetual",
    funding_rate: 0, open_interest: null, last_traded_at: 10_000, ...o,
  });
  expect(solPerps([t({}), t({ index_id: "BTC" }), t({ contract_type: "futures" }), t({ last_traded_at: 1 })], 10_000_000)).toHaveLength(1);
});
