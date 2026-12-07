import type { PythPrice } from "@liqline/markets";

/** A Pyth price older than this is too stale to measure risk or size cover against (the checkup uses the same limit). */
export const LIVE_SECS = 600;

/** The price the risk card and the cover sizing use, and where it came from. */
export interface Mark { price: number; conf: number | null; at: number; source: string; pyth: boolean; note: string | null }

/**
 * Pyth's on-chain price when it is fresh. Otherwise the venue's own mark for a position loaded from Jupiter,
 * then the last hourly CoinGecko close, each labelled so nobody mistakes it for the settling price.
 */
export function pickMark(asset: string, pyth: PythPrice | null, nowS: number, venue?: { price: number; at: number }, coingecko?: { price: number; at: number }): Mark | null {
  const age = pyth ? nowS - pyth.publishTime : Infinity;
  if (pyth && age <= LIVE_SECS) return { price: pyth.price, conf: pyth.conf, at: pyth.publishTime * 1000, source: `Pyth ${asset}/USD (on-chain)`, pyth: true, note: null };
  const why = pyth
    ? `Pyth's on-chain ${asset} price on this network is ${ago(age)} old, so it can't be used here.`
    : `Pyth has no on-chain ${asset} price on this network.`;
  if (venue && venue.price > 0) return { price: venue.price, conf: null, at: venue.at, source: "Jupiter Perps mark price", pyth: false, note: `${why} Using Jupiter's mark price for your position instead.` };
  if (coingecko && coingecko.price > 0) return { price: coingecko.price, conf: null, at: coingecko.at, source: "Data by CoinGecko API (last hourly price)", pyth: false, note: `${why} Using CoinGecko's last hourly price instead.` };
  return null;
}

function ago(secs: number): string {
  if (secs < 3600) return `${Math.round(secs / 60)} minutes`;
  if (secs < 172_800) return `${Math.round(secs / 3600)} hours`;
  return `${Math.round(secs / 86400)} days`;
}
