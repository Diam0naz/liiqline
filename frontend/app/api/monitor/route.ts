/**
 * Everything the Monitor page shows, read live: the SOL price from Pyth and CoinGecko, every crash
 * market and its pool, the keeper and sponsor wallets, and alerts when something needs attention.
 * Chain data is cached for 15 seconds, the CoinGecko chart for 5 minutes.
 */
import { NextResponse } from "next/server";
import { Connection, PublicKey } from "@solana/web3.js";
import { getAssociatedTokenAddressSync } from "@solana/spl-token";
import { PmAmmClient } from "@pm-amm/sdk";
import { CLUSTERS, GRACE_SECS, PM_AMM, fetchMarkets, listSolMarkets, marketState, readPythSol, type Cluster } from "@liqline/markets";
import { priceRange } from "@liqline/data";
import { KEEPER_ADDRESS, SPONSOR_ADDRESS } from "@/lib/config";
import { hideKeys } from "@liqline/markets";

export const dynamic = "force-dynamic";

const CHAIN_TTL = 15_000;
const CHART_TTL = 300_000;
const SEED_USDC = Number(process.env.MARKET_SEED_USDC || 10);
const CREATE_HOUR = Number(process.env.CREATE_HOUR_UTC || 14);

let chainCache: { at: number; body: unknown } | null = null;
let chartCache: { at: number; points: [number, number][] } | null = null;

export type Level = "ok" | "warn" | "bad";
export interface Alert { level: Level; title: string; detail: string }

async function chart(): Promise<[number, number][] | null> {
  if (chartCache && Date.now() - chartCache.at < CHART_TTL) return chartCache.points;
  const base = process.env.COINGECKO_API_BASE, key = process.env.COINGECKO_API_KEY;
  if (!base || !key) return null;
  const now = Math.floor(Date.now() / 1000);
  // Two days gives hourly points; we show the last 24 hours plus a day of context.
  const points = (await priceRange({ base, key }, now - 2 * 86_400, now)) as [number, number][];
  chartCache = { at: Date.now(), points };
  return points;
}

export async function GET() {
  if (chainCache && Date.now() - chainCache.at < CHAIN_TTL) return NextResponse.json(chainCache.body);
  const cluster = (process.env.NEXT_PUBLIC_CLUSTER || "devnet") as Cluster;
  const rpc = process.env.KEEPER_RPC_URL || process.env.NEXT_PUBLIC_RPC_URL;
  if (!rpc) return NextResponse.json({ error: "no RPC configured" }, { status: 503 });
  try {
    const conn = new Connection(rpc, "confirmed");
    const usdc = CLUSTERS[cluster].usdc;
    const pm = PmAmmClient.readOnly(conn, PM_AMM, usdc);
    const keeper = new PublicKey(KEEPER_ADDRESS), sponsor = new PublicKey(SPONSOR_ADDRESS);
    const tokenBalance = (owner: PublicKey) => conn.getTokenAccountBalance(owner).then((b) => Number(b.value.uiAmount ?? 0)).catch(() => 0);

    const [pyth, crashes, slot, keeperSol, keeperUsdc, sponsorSol, points] = await Promise.all([
      readPythSol(conn),
      listSolMarkets(conn),
      conn.getSlot("confirmed"),
      conn.getBalance(keeper),
      tokenBalance(getAssociatedTokenAddressSync(usdc, keeper)),
      conn.getBalance(sponsor),
      chart().catch(() => null),
    ]);
    const now = (await conn.getBlockTime(slot)) ?? Math.floor(Date.now() / 1000);
    const accounts = await fetchMarkets(pm, crashes.map((c) => c.market));
    const pools = await Promise.all(crashes.map((c) => tokenBalance(pm.marketVault(c.market))));

    const markets = crashes.map((c, i) => {
      const a = accounts[i];
      const state = a ? marketState(a, now) : null;
      const name = a ? Buffer.from(a.name).toString("utf8").replace(/\0+$/, "") : "";
      return {
        market: c.market.toBase58(), name, strike: c.strike, startTs: c.startTs, endTs: c.endTs, touched: c.touched,
        resolved: a?.resolved ?? false, winner: state?.winner ?? null, yesPrice: state?.price ?? null, pool: pools[i] ?? 0,
        distance: (pyth.price - c.strike) / pyth.price,
      };
    }).reverse(); // newest first

    const cg = points?.length ? points[points.length - 1]! : null;
    const alerts: Alert[] = [];
    const pythAge = now - pyth.publishTime;
    alerts.push(pythAge > 120
      ? { level: "bad", title: "Pyth price is stale", detail: `Last update ${pythAge}s ago. Crashes can't be proven until it updates.` }
      : { level: "ok", title: "Pyth price is fresh", detail: `Updated ${Math.max(0, pythAge)}s ago.` });
    if (cg) {
      const gap = Math.abs(pyth.price - cg[1]) / pyth.price;
      alerts.push(gap > 0.02
        ? { level: "warn", title: "Price sources disagree", detail: `Pyth and CoinGecko differ by ${(gap * 100).toFixed(1)}%. CoinGecko is up to a few minutes behind.` }
        : { level: "ok", title: "Price sources agree", detail: `Pyth and CoinGecko are within ${(gap * 100).toFixed(2)}%.` });
    }
    const open = markets.filter((m) => !m.resolved);
    const late = open.filter((m) => now > m.endTs + GRACE_SECS + 3600);
    if (late.length) alerts.push({ level: "warn", title: `${late.length} market${late.length > 1 ? "s" : ""} waiting to settle`, detail: "Ended over an hour ago and not settled. Anyone can settle from the app." });
    const live = open.filter((m) => now < m.endTs);
    for (const m of live) {
      if (m.touched) alerts.push({ level: "ok", title: "Crash proven", detail: `SOL touched $${m.strike.toFixed(2)}. This market will settle YES.` });
      else if (m.distance <= 0) alerts.push({ level: "bad", title: "SOL is below a strike now", detail: `Price $${pyth.price.toFixed(2)} is at or under $${m.strike.toFixed(2)}. Prove the crash in the app before the price moves back.` });
      else if (m.distance < 0.01) alerts.push({ level: "warn", title: "SOL is close to a strike", detail: `Only ${(m.distance * 100).toFixed(2)}% above $${m.strike.toFixed(2)}.` });
    }
    if (!live.length && new Date(now * 1000).getUTCHours() >= CREATE_HOUR) alerts.push({ level: "warn", title: "No open market", detail: `Today's market should open after ${CREATE_HOUR}:00 UTC. Check the keeper bot.` });
    alerts.push(keeperSol / 1e9 < 0.2 || keeperUsdc < SEED_USDC
      ? { level: "bad", title: "Keeper wallet is low", detail: `${(keeperSol / 1e9).toFixed(3)} SOL and ${keeperUsdc.toFixed(2)} USDC. It needs ${SEED_USDC} USDC and some SOL to open each market.` }
      : { level: "ok", title: "Keeper wallet funded", detail: `${(keeperSol / 1e9).toFixed(3)} SOL, ${keeperUsdc.toFixed(2)} USDC.` });
    if (cluster === "devnet") alerts.push(sponsorSol / 1e9 < 0.2
      ? { level: "warn", title: "Test-wallet sponsor is low", detail: `${(sponsorSol / 1e9).toFixed(3)} SOL left: about ${Math.floor(sponsorSol / 1e9 / 0.01)} more test wallets.` }
      : { level: "ok", title: "Test-wallet sponsor funded", detail: `${(sponsorSol / 1e9).toFixed(3)} SOL: about ${Math.floor((sponsorSol / 1e9 - 0.1) / 0.01)} more test wallets.` });

    const body = {
      at: Date.now(), chainTime: now, cluster,
      pyth: { price: pyth.price, conf: pyth.conf, publishTime: pyth.publishTime, age: pythAge },
      coingecko: cg ? { price: cg[1], at: cg[0] } : null,
      chart: points ? points.filter(([t]) => t >= (now - 86_400) * 1000) : null,
      markets,
      wallets: { keeper: { address: KEEPER_ADDRESS, sol: keeperSol / 1e9, usdc: keeperUsdc }, sponsor: { address: SPONSOR_ADDRESS, sol: sponsorSol / 1e9 } },
      alerts,
    };
    chainCache = { at: Date.now(), body };
    return NextResponse.json(body);
  } catch (e) {
    return NextResponse.json({ error: e instanceof Error ? hideKeys(e.message) : "monitor failed" }, { status: 502 });
  }
}
