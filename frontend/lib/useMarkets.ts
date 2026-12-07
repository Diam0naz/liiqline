"use client";
import { friendlyError } from "./errors";
import { useCallback, useEffect, useRef, useState } from "react";
import { useConnection } from "@solana/wallet-adapter-react";
import { getAssociatedTokenAddressSync } from "@solana/spl-token";
import { PublicKey } from "@solana/web3.js";
import type { MarketAccount } from "@pm-amm/sdk";
import { PmAmmClient } from "@pm-amm/sdk";
import { PM_AMM, SOL_USD_FEED, fetchMarkets, listCrashMarkets, marketState, readPythFeed, readPythSol, type CrashMarket, type MarketState, type PythPrice } from "@liqline/markets";
import { USDC } from "./config";

export interface LiveMarket {
  crash: CrashMarket;
  account: MarketAccount;
  state: MarketState;
  yesMint: PublicKey;
  noMint: PublicKey;
  /** Parsed from the market name, e.g. "(from $67.08)". */
  s0: number | null;
  strikePct: number | null;
  /** The signed-in user's balances, raw 6-dp units. */
  yes: number;
  no: number;
}
/**
 * `pyth` is the scope's own price: SOL/USD for "sol" and "other", the feed's price for a feed scope
 * (null if Pyth has no readable account for it). `feeds` has the live Pyth price for every other feed in the list.
 */
export interface MarketsData { markets: LiveMarket[]; pyth: PythPrice | null; feeds: Record<string, PythPrice | null>; usdc: number; sol: number; loadedAt: number }
/**
 * "sol": the SOL/USD markets. "other": markets on any feed but SOL/USD (the Markets page).
 * A Pyth feed id (hex): only that feed's markets, with that feed's price (the app page, per asset).
 */
export type MarketScope = "sol" | "other" | (string & {});
const inScope = (feed: string, scope: MarketScope) => scope === "other" ? feed !== SOL_USD_FEED : feed === (scope === "sol" ? SOL_USD_FEED : scope);

const POLL_MS = 20_000;

export function parseName(name: string): { s0: number | null; strikePct: number | null } {
  const s0 = /\(from \$([\d.]+)\)/.exec(name)?.[1];
  const k = /^\S+ -(\d+)% to/.exec(name)?.[1];
  return { s0: s0 ? Number(s0) : null, strikePct: k ? Number(k) : null };
}

export function useMarkets(owner: PublicKey | null, scope: MarketScope = "sol") {
  const { connection } = useConnection();
  const [data, setData] = useState<MarketsData | null>(null);
  const [error, setError] = useState<string | null>(null);
  const known = useRef(new Map<string, CrashMarket>());
  const lastAccounts = useRef(new Map<string, MarketAccount>());
  const current = useRef(scope);
  current.current = scope;

  // A new scope starts from an empty list: markets seen under the last one don't belong here.
  useEffect(() => { known.current.clear(); setData(null); }, [scope]);

  const load = useCallback(async () => {
    try {
      const pm = PmAmmClient.readOnly(connection, PM_AMM, USDC);
      // Markets are never deleted on-chain, but one RPC node can lag behind another and miss a market
      // created a minute ago. Keep every market we've seen, so a card never blinks out and back.
      for (const c of await listCrashMarkets(connection)) if (inScope(c.feed, scope)) known.current.set(c.market.toBase58(), c);
      const crashes = [...known.current.values()].filter((c) => inScope(c.feed, scope)).sort((x, y) => x.startTs - y.startTs);
      const otherFeeds = [...new Set(crashes.map((c) => c.feed).filter((f) => f !== SOL_USD_FEED))];
      const [accounts, pyth, feedPrices] = await Promise.all([
        fetchMarkets(pm, crashes.map((c) => c.market)),
        scope === "sol" || scope === "other" || scope === SOL_USD_FEED ? readPythSol(connection) : readPythFeed(connection, scope).catch(() => null),
        Promise.all(otherFeeds.map((f) => readPythFeed(connection, f).catch(() => null))),
      ]);
      const feeds = Object.fromEntries(otherFeeds.map((f, i) => [f, feedPrices[i] ?? null]));
      const rows = crashes.flatMap((crash, i) => {
        const account = accounts[i] ?? lastAccounts.current.get(crash.market.toBase58());
        if (!account) return [];
        lastAccounts.current.set(crash.market.toBase58(), account);
        const name = Buffer.from(account.name).toString("utf8").replace(/\0+$/, "");
        return [{ crash, account, state: marketState(account), yesMint: pm.yesMint(crash.market), noMint: pm.noMint(crash.market), ...parseName(name), yes: 0, no: 0 }];
      });
      let usdc = 0, sol = 0;
      if (owner) {
        const keys = [getAssociatedTokenAddressSync(USDC, owner), ...rows.flatMap((r) => [getAssociatedTokenAddressSync(r.yesMint, owner), getAssociatedTokenAddressSync(r.noMint, owner)])];
        const [infos, lamports] = await Promise.all([connection.getMultipleParsedAccounts(keys), connection.getBalance(owner)]);
        const amount = (i: number) => {
          const d = infos.value[i]?.data;
          return d && "parsed" in d ? Number((d.parsed as { info: { tokenAmount: { amount: string } } }).info.tokenAmount.amount) : 0;
        };
        usdc = amount(0) / 1e6;
        sol = lamports / 1e9;
        rows.forEach((r, i) => { r.yes = amount(1 + 2 * i); r.no = amount(2 + 2 * i); });
      }
      if (current.current !== scope) return; // the person switched asset while this load ran
      setData({ markets: rows.reverse(), pyth, feeds, usdc, sol, loadedAt: Date.now() });
      setError(null);
    } catch (e) {
      if (current.current === scope) setError(friendlyError(e));
    }
  }, [connection, owner, scope]);

  useEffect(() => {
    void load();
    const id = setInterval(() => { if (document.visibilityState === "visible") void load(); }, POLL_MS);
    return () => clearInterval(id);
  }, [load]);

  return { data, error, reload: load };
}
