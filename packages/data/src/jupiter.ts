/** Jupiter Perps positions from Jupiter's public API (no key). Read-only. */
export const JUPITER_POSITIONS = "https://perps-api.jup.ag/v1/positions";
/** Jupiter Perps markets by the token mint it reports, with that token's decimals (seen in live records, 7 Dec 2026). */
export const PERP_MARKETS: Readonly<Record<string, { asset: PerpAsset; decimals: number }>> = {
  So11111111111111111111111111111111111111112: { asset: "SOL", decimals: 9 },
  "3NZ9JMVBmGAqocybic2c7LQCJScmgsAZ6vQqTDzcqmJh": { asset: "BTC", decimals: 8 },
  "7vfCXTUXx5WJV5JADk17DUJ4ksgau7utNKj4b963voxs": { asset: "ETH", decimals: 8 },
};
export const PERP_ASSETS = ["SOL", "BTC", "ETH"] as const;
export type PerpAsset = (typeof PERP_ASSETS)[number];

/** Raw API fields we use. Numbers arrive as strings; some are human units, some raw (see parse). */
export interface JupiterRawPosition {
  positionPubkey?: string; side: string; marketMint: string;
  size: string; sizeUsdDelta: string; sizeTokenAmount: string;
  collateral: string; collateralUsd: string;
  entryPrice: string; markPrice: string; liquidationPrice: string;
  leverage: string; updatedTime: number;
}

export interface JupiterPosition {
  venue: "Jupiter Perps";
  asset: PerpAsset;
  side: "long" | "short";
  /** In the asset's own units (SOL, BTC or ETH) */
  size: number;
  /** USD */
  sizeUsd: number;
  entry: number;
  mark: number;
  /** USD, as Jupiter counts it */
  collateral: number;
  /** Jupiter's own liquidation price, including its fees */
  venueLiquidationPrice: number;
  leverage: number;
  updatedAt: number;
}

const num = (s: string, name: string): number => {
  const n = Number(s);
  if (!Number.isFinite(n)) throw new Error(`Jupiter: ${name} is not a number`);
  return n;
};
/** Within `tol` of each other, or within `abs` (the API rounds some fields to cents, which on a few dollars is more than 0.1%). */
const close = (a: number, b: number, tol: number, abs = 0) => Math.abs(a - b) <= Math.max(tol * Math.max(Math.abs(a), Math.abs(b)), abs);

/**
 * Field units seen in the live API on 4 Dec 2026:
 * size = USD; sizeUsdDelta = USD x 1e6; sizeTokenAmount = tokens x 10^decimals (SOL 9, BTC and ETH 8);
 * collateral = USD; collateralUsd = USD x 1e6. We check they agree and refuse the record if not.
 */
export function parseJupiterPosition(r: JupiterRawPosition): JupiterPosition {
  const market = PERP_MARKETS[r.marketMint];
  if (!market) throw new Error("Jupiter: unknown market");
  if (r.side !== "long" && r.side !== "short") throw new Error("Jupiter: unknown side");
  const sizeUsd = num(r.size, "size"), size = num(r.sizeTokenAmount, "sizeTokenAmount") / 10 ** market.decimals;
  const collateral = num(r.collateral, "collateral"), entry = num(r.entryPrice, "entryPrice");
  if (!close(sizeUsd, num(r.sizeUsdDelta, "sizeUsdDelta") / 1e6, 0.001, 0.006)) throw new Error("Jupiter: size units changed");
  if (!close(collateral, num(r.collateralUsd, "collateralUsd") / 1e6, 0.001, 0.006)) throw new Error("Jupiter: collateral units changed");
  if (!(size > 0) || !close(sizeUsd / size, entry, 0.01)) throw new Error("Jupiter: size, token amount and entry price disagree");
  return {
    venue: "Jupiter Perps", asset: market.asset, side: r.side, size, sizeUsd, entry,
    mark: num(r.markPrice, "markPrice"), collateral,
    venueLiquidationPrice: num(r.liquidationPrice, "liquidationPrice"),
    leverage: num(r.leverage, "leverage"), updatedAt: r.updatedTime,
  };
}

/** All open SOL, BTC and ETH positions for a wallet. Bad records throw rather than show wrong numbers. */
export async function fetchJupiterPositions(wallet: string): Promise<JupiterPosition[]> {
  if (!/^[1-9A-HJ-NP-Za-km-z]{32,44}$/.test(wallet)) throw new Error("That isn’t a Solana wallet address. Check it and try again.");
  for (let attempt = 0; ; attempt++) {
    try {
      const res = await fetch(`${JUPITER_POSITIONS}?walletAddress=${wallet}`, { signal: AbortSignal.timeout(20_000) });
      if (!res.ok) throw new Error(`Jupiter API ${res.status}`);
      const body = (await res.json()) as { dataList?: JupiterRawPosition[] };
      return (body.dataList ?? []).filter((p) => p.marketMint in PERP_MARKETS).map(parseJupiterPosition);
    } catch (e) {
      if (attempt >= 3) throw e;
      await new Promise((r) => setTimeout(r, 1500 * (attempt + 1)));
    }
  }
}

/** Only the SOL positions (the app page's position panel works against SOL markets). */
export async function fetchJupiterSolPositions(wallet: string): Promise<JupiterPosition[]> {
  return (await fetchJupiterPositions(wallet)).filter((p) => p.asset === "SOL");
}
