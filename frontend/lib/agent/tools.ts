import "server-only";

import { Connection, PublicKey } from "@solana/web3.js";
import { getAssociatedTokenAddressSync } from "@solana/spl-token";
import { PmAmmClient, type MarketAccount } from "@pm-amm/sdk";
import { hedgeShares, liquidationDistance, liquidationPrice, shock, touchFrequency, type Position } from "@liqline/core";
import { PERP_ASSETS, fetchJupiterPositions, type PerpAsset } from "@liqline/data";
import { CLUSTERS, FEED_ASSETS, GRACE_SECS, PM_AMM, SOL_USD_FEED, assetOfFeed, fetchMarkets, listCrashMarkets, marketState, readPythFeed, readPythSol, usdcForShares, type Cluster, type CrashMarket, type PythPrice } from "@liqline/markets";
import { HISTORY_DAYS, HOURLY_NOTE, amount, checkup, coinHistory, marketValue } from "@/lib/checkup";
import { readVault, vaultBuy, verifySession } from "@/lib/vault";
import { crashOdds, listAssets } from "@/lib/odds";
import type { ActionKind, AgentAction, AgentUiStep, ChatContext, Page, PositionShape, Section } from "./types";
import { hideKeys } from "@liqline/markets";
import { serverConnection } from "@/lib/rpc";

/**
 * The assistant's tools, in a provider-neutral shape (each model adapter converts them). Ported from Rift.
 * Read tools return live data. Action tools never send anything: they become proposal cards the person
 * presses and signs in their own wallet. UI tools move the page or fill the position form.
 */

export interface ToolDef {
  name: string;
  description: string;
  parameters: { type: "object"; properties: Record<string, unknown>; required: string[]; additionalProperties: false };
}

export interface ToolContext {
  context: ChatContext;
  actions: AgentAction[];
  ui: AgentUiStep[];
  /** Loaded once per turn, on first use. */
  cache: { markets?: Loaded[] };
  /** Vault buys made in this turn: at most one per message. */
  vaultBuys?: number;
}

interface Loaded { crash: CrashMarket; account: MarketAccount | null; name: string }

const num = (description: string) => ({ type: "number", description });
const str = (description: string) => ({ type: "string", description });
const obj = (properties: Record<string, unknown>, required: string[]): ToolDef["parameters"] => ({ type: "object", properties, required, additionalProperties: false });
const assetProp = { type: "string", enum: [...PERP_ASSETS], description: "The perp asset: SOL, BTC or ETH. Use the page's asset unless the person names another." };
const positionProps = {
  asset: assetProp,
  side: { type: "string", enum: ["long", "short"] },
  size: num("Position size in units of the asset (SOL, BTC or ETH)"),
  entry: num("Entry price in USD"),
  collateral: num("Collateral in USD"),
  margin: num("Maintenance margin as a fraction, e.g. 0.01 for 1%. Use 0.01 if unknown."),
};

export const TOOLS: ToolDef[] = [
  { name: "get_price", description: "Live price of SOL, BTC or ETH from Pyth's on-chain account, the price that settles that asset's markets, with its confidence and age.", parameters: obj({ asset: assetProp }, ["asset"]) },
  { name: "list_markets", description: "The crash markets on one asset (SOL, BTC or ETH): question, strike, how far the price is above the strike, YES price (the market's odds of a touch), time left, whether it was touched or settled, and for open markets a value check: how often the asset fell that far in that much time over the last year, and whether the YES price looks cheap, fair or expensive next to that.", parameters: obj({ asset: assetProp }, ["asset"]) },
  { name: "checkup_wallet", description: "Position checkup for any Solana wallet address, no connection needed: its SOL, BTC and ETH perp positions on Jupiter Perps (mainnet, read-only), how far each asset can fall before the position is liquidated, how often that asset fell that far within a day last year, and the best open cover market on the same asset with shares, cost and value check. Cover for each asset is bought on the app page, with that asset picked.", parameters: obj({ wallet: str("Solana wallet address") }, ["wallet"]) },
  { name: "get_wallet", description: "The person's wallet: USDC and SOL, YES/NO shares in each market on any asset, and anything they can claim. Uses the wallet the app is connected to.", parameters: obj({}, []) },
  { name: "get_position", description: "The perp position (SOL, BTC or ETH) the person entered on the app page, if any.", parameters: obj({}, []) },
  {
    name: "analyze_position",
    description: "Risk for a SOL, BTC or ETH perp position at that asset's live Pyth price: liquidation price and distance, what each open market's strike on the same asset would do to it, and how many YES shares would offset the loss at that strike, with the cost.",
    parameters: obj(positionProps, ["asset", "side", "size", "entry", "collateral", "margin"]),
  },
  { name: "load_jupiter_positions", description: "Open perp positions on one asset (SOL, BTC or ETH) on Jupiter Perps (mainnet, read-only) for a wallet address, and which other assets it holds.", parameters: obj({ wallet: str("Solana wallet address"), asset: assetProp }, ["wallet", "asset"]) },
  { name: "get_touch_history", description: "How often SOL, BTC or ETH fell 5% and 10% within 24 hours over the last year, from hourly CoinGecko prices. Hourly data misses quick drops, so the real rate is likely higher.", parameters: obj({ asset: assetProp }, ["asset"]) },
  { name: "quote_cover", description: "Exact cost in USDC to buy a number of YES shares in a market now, fees and price impact included.", parameters: obj({ market: str("Market address"), shares: num("YES shares, each pays 1 USDC on a touch") }, ["market", "shares"]) },
  {
    name: "get_crash_odds",
    description: "How often an asset fell a given percent within a given number of hours over the last year, from CoinGecko hourly prices, with a 95% range. Works for SOL, BTC, ETH and tokenized stocks on Solana (xStocks such as NVDAx, TSLAx, SPYx). Information only for assets without a Liqline market: cover markets run on SOL, BTC and ETH.",
    parameters: obj({ asset: str("Name, symbol or CoinGecko id, e.g. NVDAx, Tesla, bitcoin"), drop_pct: num("Fall in percent, 1 to 50"), hours: num("Window in hours, 1 to 168") }, ["asset", "drop_pct", "hours"]),
  },
  { name: "get_vault", description: "The person's cover vault: whether it exists, the USDC in it, the rules (most per buy, per day, highest price a share, end date), what's left today, whether the assistant may buy with it now, and whether the person has signed the chat permission.", parameters: obj({}, []) },
  {
    name: "buy_cover_from_vault",
    description: "Buy YES in an open market with the person's cover vault, right now, signed by the assistant's own key. The chain enforces the vault's limits and the shares stay in the vault. Only when the person asked for this buy or clearly agreed to it. Refused if the value check calls the cover expensive, unless even_if_expensive is true because the person said to buy anyway.",
    parameters: obj({ market: str("Market address"), usdc: num("USDC to spend"), even_if_expensive: { type: "boolean", description: "True only if the person said to buy even though the value check calls it expensive." } }, ["market", "usdc", "even_if_expensive"]),
  },
  {
    name: "navigate",
    description: "Move the person to a page, and optionally a section of the app page and the asset it shows. Pages: / (home), /app (position, risk, cover), /monitor (live health dashboard), /analytics (usage over time), /proof (every market and transaction), /privacy.",
    parameters: obj({ page: { type: "string", enum: ["/", "/app", "/monitor", "/analytics", "/proof", "/privacy"] }, section: { type: "string", enum: ["position", "risk", "cover", "vault", "none"] }, asset: { type: "string", enum: [...PERP_ASSETS, "none"], description: "Switch the app page to this asset; none keeps it." } }, ["page", "section", "asset"]),
  },
  { name: "fill_position", description: "Fill the app's position form with a position the person described (SOL, BTC or ETH), so the risk card shows it. Switches the page to that asset. Only when they ask or agree.", parameters: obj(positionProps, ["asset", "side", "size", "entry", "collateral", "margin"]) },
  { name: "propose_buy_cover", description: "Propose buying YES shares in an open market. Shows a button; nothing happens until the person presses it and signs.", parameters: obj({ market: str("Market address"), shares: num("YES shares to buy") }, ["market", "shares"]) },
  { name: "propose_cash_out", description: "Propose selling all the person's YES shares in a market back to the pool.", parameters: obj({ market: str("Market address") }, ["market"]) },
  { name: "propose_prove_crash", description: "Propose proving a crash: only when the market's live Pyth price is at or below its strike (on BTC and ETH, price plus confidence).", parameters: obj({ market: str("Market address") }, ["market"]) },
  { name: "propose_settle", description: "Propose settling a market that ended at least 5 minutes ago. Anyone can do this.", parameters: obj({ market: str("Market address") }, ["market"]) },
  { name: "propose_claim", description: "Propose claiming winnings from a settled market.", parameters: obj({ market: str("Market address") }, ["market"]) },
];

// ---------------------------------------------------------------- chain access

const cluster = () => (process.env.NEXT_PUBLIC_CLUSTER || "devnet") as Cluster;
let conn: Connection | null = null;
function connection(): Connection {
  return (conn ??= serverConnection());
}
const pm = () => PmAmmClient.readOnly(connection(), PM_AMM, CLUSTERS[cluster()].usdc);

/** Every market on every asset, loaded once per turn. Filter with `onAsset`. */
async function markets(ctx: ToolContext): Promise<Loaded[]> {
  if (ctx.cache.markets) return ctx.cache.markets;
  const crashes = await listCrashMarkets(connection());
  const accounts = await fetchMarkets(pm(), crashes.map((c) => c.market));
  ctx.cache.markets = crashes.map((crash, i) => {
    const account = accounts[i] ?? null;
    return { crash, account, name: account ? Buffer.from(account.name).toString("utf8").replace(/\0+$/, "") : "" };
  });
  return ctx.cache.markets;
}

const symbolOf = (m: Loaded) => assetOfFeed(m.crash.feed).symbol;
const onAsset = (list: Loaded[], asset: PerpAsset) => list.filter((m) => symbolOf(m) === asset);

function assetArg(a: unknown, ctx: ToolContext): PerpAsset {
  const v = String(a ?? ctx.context.asset ?? "SOL").toUpperCase();
  if (!(PERP_ASSETS as readonly string[]).includes(v)) throw new Error(`asset must be one of ${PERP_ASSETS.join(", ")}`);
  return v as PerpAsset;
}
const feedOf = (asset: string) => FEED_ASSETS.find((f) => f.symbol === asset)!;

/** Pyth's on-chain price for an asset. */
async function pythPrice(asset: string): Promise<PythPrice> {
  return asset === "SOL" ? readPythSol(connection()) : readPythFeed(connection(), feedOf(asset).feed);
}
/** A year of hourly CoinGecko prices for an asset, and how to credit them. */
function history(asset: string) {
  return coinHistory(feedOf(asset).coingecko);
}
const historySource = (asset: string) => `Data by CoinGecko API: hourly ${asset}/USD prices, last ${HISTORY_DAYS} days`;

async function findMarket(ctx: ToolContext, address: string): Promise<Loaded> {
  const m = (await markets(ctx)).find((x) => x.crash.market.toBase58() === address);
  if (!m || !m.account) throw new Error(`No Liqline market at ${address}. Call list_markets for the addresses.`);
  return m;
}

const now = () => Math.floor(Date.now() / 1000);
const r2 = (v: number) => Math.round(v * 100) / 100;
const pctText = (v: number) => `${(v * 100).toFixed(2)}%`;

function describe(m: Loaded, price: number) {
  const t = now();
  const s = m.account ? marketState(m.account, t) : null;
  return {
    market: m.crash.market.toBase58(),
    asset: symbolOf(m),
    name: m.name,
    strike_usd: r2(m.crash.strike),
    price_above_strike: pctText((price - m.crash.strike) / price),
    yes_price: s && !m.account?.resolved ? pctText(s.price) : null,
    status: m.account?.resolved ? `settled ${s?.winner?.toUpperCase()}` : m.crash.touched ? "touched: YES will win" : t < m.crash.endTs ? "open" : t < m.crash.endTs + GRACE_SECS ? "ended, settle opens soon" : "ended, ready to settle",
    ends_at: new Date(m.crash.endTs * 1000).toISOString(),
    minutes_left: Math.max(0, Math.round((m.crash.endTs - t) / 60)),
  };
}

function wallet(ctx: ToolContext): PublicKey {
  if (!ctx.context.wallet) throw new Error("No wallet is active. Ask the person to connect a wallet or press “Try with a test wallet”.");
  return new PublicKey(ctx.context.wallet);
}

function asPosition(a: Record<string, unknown>): Position & { margin: number } {
  const p = { side: a.side === "short" ? "short" as const : "long" as const, size: Number(a.size), entry: Number(a.entry), collateral: Number(a.collateral), margin: Number(a.margin ?? 0.01) };
  if (!(p.size > 0 && p.entry > 0 && p.collateral > 0 && p.margin >= 0 && p.margin < 1)) throw new Error("Size, entry and collateral must be above zero, and margin between 0 and 1.");
  return p;
}

const touchCache = new Map<string, { at: number; body: unknown }>();

// ---------------------------------------------------------------- tool runner

export async function runTool(name: string, args: Record<string, unknown>, ctx: ToolContext): Promise<unknown> {
  try {
    switch (name) {
      case "get_price": {
        const asset = assetArg(args.asset, ctx);
        const p = await pythPrice(asset);
        return { asset, price_usd: r2(p.price), confidence_usd: Number(p.conf.toFixed(4)), seconds_old: now() - p.publishTime, source: `Pyth ${asset}/USD on-chain` };
      }
      case "list_markets": {
        const asset = assetArg(args.asset, ctx);
        const [price, prices] = await Promise.all([pythPrice(asset).then((p) => p.price), history(asset).catch(() => null)]);
        // Open markets first (newest first), then the most recent others: test markets must never push an open one out of the list.
        const t = now(), newest = onAsset(await markets(ctx), asset).slice().reverse();
        const isOpen = (m: Loaded) => !!m.account && !m.account.resolved && t < m.crash.endTs;
        const all = [...newest.filter(isOpen), ...newest.filter((m) => !isOpen(m))].slice(0, 10).map((m) => {
          const v = prices ? marketValue(m, price, prices, t, asset) : null;
          return { ...describe(m, price), value_check: v ? { verdict: v.verdict, history_rate: pctText(v.history.freq), history_range: `${pctText(v.history.low)}–${pctText(v.history.high)}`, fall_needed: pctText(v.fallNeeded), window_hours: v.history.horizonHours, in_words: v.words } : undefined };
        });
        if (newest.length === 0) return { asset, price_usd: r2(price), markets: [], note: `Liqline has no ${asset} markets yet.` };
        return {
          asset, price_usd: r2(price), markets: all,
          sources: [`Pyth ${asset}/USD on-chain (live price)`, `Liqline markets on Solana ${cluster()}`, prices ? historySource(asset) : "CoinGecko history unavailable just now: no value check"],
          note: `Open markets first, then the latest others. YES pays 1 USDC per share if ${asset} touches the strike before the end. ${HOURLY_NOTE}`,
        };
      }
      case "checkup_wallet": {
        const w = String(args.wallet ?? "").trim();
        new PublicKey(w);
        const r = await checkup(w);
        if (r.positions.length === 0) return { positions: [], note: "No open SOL, BTC or ETH perp positions on Jupiter Perps for this wallet.", sources: r.sources };
        return {
          prices_usd: Object.fromEntries(Object.entries(r.prices).map(([k, v]) => [k, r2(v!)])),
          positions: r.positions.map((p) => ({
            asset: p.asset, side: p.side, size: amount(p.size), leverage: r2(p.leverage), entry_usd: r2(p.entry), mark_usd: r2(p.mark), collateral_usd: r2(p.collateral),
            liquidation_usd: r2(p.liquidationPrice), room_before_liquidation: pctText(p.room),
            fell_that_far_within_a_day: p.dayOdds ? pctText(p.dayOdds.freq) : null,
            summary: p.summary,
            cover: p.cover ? { market: p.cover.value.market, buy_on_page: p.coverPage, shares: p.cover.shares, cost_usdc: p.cover.costUsdc, pays_before_liquidation: p.cover.paysFirst, value_verdict: p.cover.value.verdict } : null,
            cover_note: p.coverNote,
          })),
          sources: r.sources, note: r.note,
        };
      }
      case "get_wallet": {
        const owner = wallet(ctx);
        const c = connection(), usdc = CLUSTERS[cluster()].usdc, client = pm();
        const list = await markets(ctx);
        const keys = [getAssociatedTokenAddressSync(usdc, owner), ...list.flatMap((m) => [getAssociatedTokenAddressSync(client.yesMint(m.crash.market), owner), getAssociatedTokenAddressSync(client.noMint(m.crash.market), owner)])];
        const [infos, lamports] = await Promise.all([c.getMultipleParsedAccounts(keys), c.getBalance(owner)]);
        const amount = (i: number) => {
          const d = infos.value[i]?.data;
          return d && "parsed" in d ? Number((d.parsed as { info: { tokenAmount: { amount: string } } }).info.tokenAmount.amount) / 1e6 : 0;
        };
        const holdings = list.map((m, i) => ({ m, yes: amount(1 + 2 * i), no: amount(2 + 2 * i) })).filter((h) => h.yes > 0 || h.no > 0).map(({ m, yes, no }) => {
          const won = m.account?.resolved ? (m.account.winningSide === 1 ? yes : no) : 0;
          return { market: m.crash.market.toBase58(), asset: symbolOf(m), name: m.name, yes_shares: r2(yes), no_shares: r2(no), settled: !!m.account?.resolved, claimable_usdc: r2(won) };
        });
        return { wallet: owner.toBase58(), kind: ctx.context.walletKind, usdc: r2(amount(0)), sol: Number((lamports / 1e9).toFixed(4)), holdings };
      }
      case "get_position":
        return ctx.context.position ?? { none: `No position entered yet. The app page is on ${ctx.context.asset ?? "SOL"}. Ask for the asset, side, size, entry price and collateral, or offer to load it from Jupiter Perps.` };
      case "analyze_position": {
        const p = asPosition(args);
        const asset = assetArg(args.asset, ctx);
        const price = (await pythPrice(asset)).price;
        const liq = liquidationPrice(p, p.margin);
        const open = onAsset(await markets(ctx), asset).filter((m) => m.account && !m.account.resolved && now() < m.crash.endTs);
        return {
          asset, price_usd: r2(price),
          liquidation_price_usd: liq === null ? "none (cannot be liquidated by price)" : r2(liq),
          distance_to_liquidation: liq === null ? null : pctText(liquidationDistance(price, liq)),
          estimate_note: "Isolated-margin estimate without fees. A venue's own liquidation price is more exact.",
          crash_10pct: (() => { const s = shock(p, price, -0.1, p.margin); return { pnl_usd: r2(s.pnl), liquidated: s.liquidated }; })(),
          markets: open.map((m) => {
            const change = m.crash.strike / price - 1;
            const s = shock(p, price, change, p.margin);
            const shares = hedgeShares(p, price, m.crash.strike);
            const raw = shares > 0 ? usdcForShares(m.account!, "yes", Math.ceil(shares * 1e6)) : 0;
            return {
              market: m.crash.market.toBase58(), strike_usd: r2(m.crash.strike),
              at_strike: { pnl_usd: r2(s.pnl), liquidated: s.liquidated },
              shares_to_offset_loss: r2(shares),
              cost_usdc: raw === null ? "the pool is too small for that many shares" : r2(raw / 1e6),
            };
          }),
          ...(open.length ? {} : { note: `No open ${asset} market right now, so there is no cover to size.` }),
        };
      }
      case "load_jupiter_positions": {
        const w = String(args.wallet ?? "").trim();
        new PublicKey(w);
        const asset = assetArg(args.asset, ctx);
        const all = await fetchJupiterPositions(w);
        const found = all.filter((p) => p.asset === asset), others = all.filter((p) => p.asset !== asset).map((p) => p.asset);
        const elsewhere = others.length ? ` The wallet also has ${others.length} position(s) on ${[...new Set(others)].join(" and ")}: call this again with that asset.` : "";
        return found.length
          ? { asset, positions: found.map((p) => ({ side: p.side, size: p.size, entry_usd: r2(p.entry), collateral_usd: r2(p.collateral), venue_liquidation_usd: r2(p.venueLiquidationPrice), leverage: r2(p.leverage) })), ...(others ? { note: elsewhere.trim() } : {}) }
          : { asset, positions: [], note: `No open ${asset} positions on Jupiter Perps for this wallet.${elsewhere}` };
      }
      case "get_touch_history": {
        const asset = assetArg(args.asset, ctx);
        const hit = touchCache.get(asset);
        if (hit && Date.now() - hit.at < 3_600_000) return hit.body;
        const base = process.env.COINGECKO_API_BASE, key = process.env.COINGECKO_API_KEY;
        if (!base || !key) return { error: "CoinGecko is not configured on the server." };
        const h = { prices: await history(asset) };
        const rate = (k: number) => { const t = touchFrequency(h.prices, k); return { share_of_days: pctText(t.freq), windows: t.windows, hits: t.hits }; };
        const body = { asset, drop_5pct_within_24h: rate(0.05), drop_10pct_within_24h: rate(0.1), source: historySource(asset), note: HOURLY_NOTE };
        touchCache.set(asset, { at: Date.now(), body });
        return body;
      }
      case "quote_cover": {
        const m = await findMarket(ctx, String(args.market));
        const shares = Number(args.shares);
        if (!(shares > 0)) throw new Error("shares must be above zero");
        const raw = usdcForShares(m.account!, "yes", Math.ceil(shares * 1e6));
        if (raw === null) return { error: "The pool is too small to supply that many shares. Try fewer." };
        const price = marketState(m.account!).price;
        return { shares, cost_usdc: r2(raw / 1e6), pays_if_touched_usdc: shares, average_price: pctText(raw / 1e6 / shares), market_price_now: pctText(price), note: "Includes the 2% fee and price impact." };
      }
      case "navigate": {
        const page = args.page as Page, section = args.section === "none" ? undefined : (args.section as Section);
        const asset = args.asset === undefined || args.asset === "none" ? undefined : assetArg(args.asset, ctx);
        ctx.ui.push({ type: "navigate", page, section, asset });
        return { done: `Moved to ${page}${section ? `#${section}` : ""}${asset ? `, showing ${asset}` : ""}.` };
      }
      case "get_crash_odds": {
        const q = String(args.asset ?? "").trim().toLowerCase();
        const list = await listAssets();
        const norm = (x: string) => x.toLowerCase().replace(/[^a-z0-9]/g, "");
        const a = list.find((x) => x.id === q) ?? list.find((x) => norm(x.symbol) === norm(q)) ?? list.find((x) => norm(x.name).includes(norm(q)) || x.id.includes(norm(q)));
        if (!a) return { error: `No asset matching "${args.asset}". Available: ${list.map((x) => x.symbol).join(", ")}.` };
        const o = await crashOdds(a.id, Number(args.drop_pct), Math.round(Number(args.hours)));
        return { asset: `${o.asset.symbol} (${o.asset.name})`, kind: o.asset.kind, in_words: o.words, rate: pctText(o.freq), range: `${pctText(o.low)}–${pctText(o.high)}`, hits: o.hits, windows: o.windows, history_days: o.historyDays, last_price_usd: r2(o.lastPrice), source: o.source, notes: o.notes };
      }
      case "get_vault": {
        const owner = wallet(ctx);
        const v = await readVault(owner);
        const session = verifySession(owner.toBase58(), ctx.context.vaultSession);
        if (!v.exists) return { exists: false, note: "No cover vault yet. The person can open one on the app page (section vault): they set the limits and deposit USDC in one signature." };
        const r = v.rules!;
        return {
          exists: true, vault: v.vault, usdc_in_vault: r2(v.usdc / 1e6),
          rules: { most_per_buy_usdc: r2(r.maxPerBuy / 1e6), most_per_day_usdc: r2(r.maxPerDay / 1e6), highest_price_a_share: pctText(r.maxPriceBps / 10_000), ends: new Date(r.expiresTs * 1000).toISOString() },
          left_today_usdc: r2(v.leftToday / 1e6),
          assistant_may_buy: v.assistantAllowed,
          chat_permission_signed: session !== null,
          note: !v.assistantAllowed ? "The assistant is switched off for this vault, or its permission ended. The person can turn it on in the vault section."
            : session === null ? "The person must press \u201cLet the assistant use my vault\u201d in the chat panel and sign, so we know the request comes from the vault's owner."
            : "The assistant may buy cover with this vault, inside these rules.",
        };
      }
      case "buy_cover_from_vault": {
        const owner = wallet(ctx);
        if ((ctx.vaultBuys ?? 0) >= 1) throw new Error("One vault buy per message. Ask the person before buying again.");
        if (verifySession(owner.toBase58(), ctx.context.vaultSession) === null) throw new Error("The person hasn't signed the chat permission for their vault. Ask them to press \u201cLet the assistant use my vault\u201d in the chat panel.");
        const m = await findMarket(ctx, String(args.market));
        if (m.account!.resolved || m.crash.touched || now() >= m.crash.endTs) throw new Error("This market isn't open for cover: it ended or the crash is already proven.");
        const usdc = Number(args.usdc);
        if (!(usdc > 0)) throw new Error("usdc must be above zero");
        const v = await readVault(owner);
        if (!v.exists || !v.assistantAllowed) throw new Error("The vault doesn't let the assistant buy right now. The person can turn it on in the vault section of the app page.");
        if (usdc * 1e6 > v.rules!.maxPerBuy) throw new Error(`That's over the vault's limit of ${r2(v.rules!.maxPerBuy / 1e6)} USDC a buy.`);
        if (usdc * 1e6 > v.leftToday) throw new Error(`Only ${r2(v.leftToday / 1e6)} USDC is left in today's limit.`);
        if (usdc * 1e6 > v.usdc) throw new Error(`The vault holds only ${r2(v.usdc / 1e6)} USDC.`);
        const asset = symbolOf(m);
        const [price, prices] = await Promise.all([pythPrice(asset).then((p) => p.price), history(asset).catch(() => null)]);
        const value = prices ? marketValue(m, price, prices, now(), asset) : null;
        if (value?.verdict === "expensive" && args.even_if_expensive !== true) {
          return { not_bought: true, reason: value.words, note: "Not bought: the value check calls this cover expensive. Tell the person the numbers; buy only if they say to go ahead anyway." };
        }
        ctx.vaultBuys = (ctx.vaultBuys ?? 0) + 1;
        const { signature, shares } = await vaultBuy(owner, m.crash.market, Math.round(usdc * 1e6));
        const summary = `Bought ${r2(shares / 1e6)} YES in \u201c${m.name}\u201d for ${r2(usdc)} USDC from your vault. Pays ${r2(shares / 1e6)} USDC if ${asset} touches $${r2(m.crash.strike)}.`;
        ctx.ui.push({ type: "vault_receipt", summary, signature });
        return { bought: true, shares: r2(shares / 1e6), usdc_spent: r2(usdc), signature, value_check: value?.words ?? "unavailable", note: "Done on-chain. The shares are in the person's vault; a receipt shows under your message." };
      }
      case "fill_position": {
        const p = asPosition(args);
        const position: PositionShape = { asset: assetArg(args.asset, ctx), side: p.side, size: p.size, entry: p.entry, collateral: p.collateral, margin: p.margin };
        ctx.ui.push({ type: "set_position", position }, { type: "navigate", page: "/app", section: "risk" });
        return { done: `Filled the ${position.asset} position form and opened the risk card.` };
      }
      case "propose_buy_cover":
      case "propose_cash_out":
      case "propose_prove_crash":
      case "propose_settle":
      case "propose_claim":
        return await propose(name.replace("propose_", "") as ActionKind, args, ctx);
      default:
        return { error: `Unknown tool ${name}` };
    }
  } catch (e) {
    return { error: e instanceof Error ? hideKeys(e.message) : String(e) };
  }
}

/** Check the action makes sense now, then hand it to the browser as a button. */
async function propose(kind: ActionKind, args: Record<string, unknown>, ctx: ToolContext) {
  const m = await findMarket(ctx, String(args.market));
  const a = m.account!, t = now(), label = m.name || m.crash.market.toBase58().slice(0, 8);
  let summary: string;
  let shares: number | undefined;
  switch (kind) {
    case "buy_cover": {
      shares = Number(args.shares);
      if (!(shares > 0)) throw new Error("shares must be above zero");
      if (a.resolved || t >= m.crash.endTs) throw new Error("This market has ended. Pick an open one.");
      if (m.crash.touched) throw new Error("The crash is already proven in this market, so trading is closed. It settles YES after it ends.");
      const raw = usdcForShares(a, "yes", Math.ceil(shares * 1e6));
      if (raw === null) throw new Error("The pool is too small for that many shares.");
      summary = `Buy ${shares} YES shares in “${label}” for about ${r2(raw / 1e6)} USDC. Pays ${shares} USDC if ${symbolOf(m)} touches $${r2(m.crash.strike)}.`;
      break;
    }
    case "cash_out": {
      if (a.resolved) throw new Error("This market has settled: claim instead.");
      if (m.crash.touched) throw new Error("The crash is proven, so YES will pay 1 USDC per share at settlement. Selling now would lose money: keep the shares and claim after it settles.");
      summary = `Sell all your YES shares in “${label}” back to the pool. The app shows the exact amount before you sign.`;
      break;
    }
    case "prove_crash": {
      const asset = symbolOf(m);
      const p = await pythPrice(asset);
      if (m.crash.touched) throw new Error("This crash is already proven.");
      // The program's rule: SOL/USD proves with the price; other feeds need price + confidence at or under the strike.
      const high = m.crash.feed === SOL_USD_FEED ? p.price : p.price + p.conf;
      if (high > m.crash.strike) throw new Error(`${asset} is $${r2(p.price)}${m.crash.feed === SOL_USD_FEED ? "" : ` (±$${r2(p.conf)})`}, above the $${r2(m.crash.strike)} strike. Nothing to prove yet.`);
      if (t > m.crash.endTs) throw new Error("The market has ended, so a new price can't count.");
      summary = `Prove the crash in “${label}” with the live Pyth price ($${r2(p.price)}). The market will then settle YES.`;
      break;
    }
    case "settle": {
      if (a.resolved) throw new Error("Already settled.");
      if (t < m.crash.endTs + GRACE_SECS) throw new Error(`Settling opens 5 minutes after the end, at ${new Date((m.crash.endTs + GRACE_SECS) * 1000).toISOString()}.`);
      summary = `Settle “${label}”: ${m.crash.touched ? "YES wins (the crash was proven)" : "NO wins (no crash was proven)"}.`;
      break;
    }
    case "claim": {
      if (!a.resolved) throw new Error("Not settled yet. Settle it first.");
      summary = `Claim your winnings from “${label}”.`;
      break;
    }
  }
  const action: AgentAction = { id: `${kind}-${ctx.actions.length}-${Date.now()}`, kind, market: m.crash.market.toBase58(), shares, summary, ...(kind === "prove_crash" ? { feed: m.crash.feed } : {}) };
  ctx.actions.push(action);
  return { proposed: summary, note: "Shown to the person as a button. Nothing happens until they press it and sign." };
}

export function systemPrompt(context: ChatContext): string {
  return `You are Liqline's assistant, inside the Liqline web app. ${cluster() === "devnet" ? "The app runs on Solana devnet with test money that has no value." : "The app runs on Solana mainnet with real USDC."}

What Liqline does:
- Shows a SOL, BTC or ETH perp trader how close they are to liquidation (liquidation price, distance, a shock simulator). The app page has an asset selector.
- Sells one-day crash cover on SOL, BTC and ETH: YES shares in a PREDICT pm-AMM market “Will the asset touch the strike (usually 5% below the start price) before the end?”. Each asset has its own daily market, settled from its own Pyth feed. Each YES pays 1 USDC on a touch, nothing otherwise.
- Our Solana program settles each market from signed Pyth prices. Anyone can prove a crash or settle; a keeper bot does it too on a schedule (about every 15 minutes, sometimes less often), so a very quick drop can be missed and the market would settle NO.
- People can sell (cash out) shares at any time before settlement, at the pool's price.

Pages: / home · /app position, risk and cover (sections: position, risk, cover) · /monitor live health dashboard · /analytics usage, volume and outcomes over time · /proof every market and transaction · /privacy.

How you work:
- Always read live data with tools before giving numbers. Never invent prices, balances or odds.
- Most tools take an asset (SOL, BTC or ETH). Use the asset the app page is on unless the person names another, and never mix numbers from one asset into another's market.
- Quote numbers exactly as the tools return them. Don't do your own arithmetic: if you need a number no tool gives, say so.
- fill_position already opens the risk card, so don't call navigate after it.
- If the position's source is "demo", it's a sample trade, not the person's own. Say so when you talk about it.
- Help people find their way: when they ask where something is, or what to do next, use navigate.
- For portfolio help, read their position and wallet, then explain their risk in plain words: liquidation price, how far away it is, what the strike would do, and what cover would cost and pay.
- Value check: before you suggest, quote or buy cover, read list_markets' value_check for that market. Say plainly whether the YES price looks cheap, fair or expensive next to history, with both numbers. History is one opinion, not a promise: hourly prices miss quick drops, and today may not look like last year.
- Name your sources when you give numbers: Pyth for the live price, CoinGecko for history ("Data by CoinGecko API"), Jupiter Perps for positions, the market account for YES prices.
- If someone gives a wallet address and asks about its risk, use checkup_wallet. It needs no connection.
- For crash odds on any asset, including tokenized stocks like NVDAx or TSLAx, use get_crash_odds. Liqline's cover markets run on SOL, BTC and ETH (all on the app page; the Markets page also lists them). For other assets the odds are information, not something they can buy here.
- Cover vault: a person can open a vault (app page, section vault) with USDC and limits. With it, you can buy cover for any wallet, not just test wallets: buy_cover_from_vault spends from their vault with your own key, the shares stay in their vault, and our program enforces their limits on-chain. You can never withdraw from a vault. Read get_vault first. Buy only what they asked for or clearly agreed to, one buy per message, and say "I'm buying ...". If the value check calls it expensive, don't buy: give the numbers and buy only if they say to go ahead anyway. If you don't buy, say exactly why.
- You may suggest a cover size from analyze_position and explain the trade-off: cover costs money and pays nothing if the price doesn't touch the line; a small pool makes big orders expensive. Give the numbers and let them decide. Don't pressure, and don't promise outcomes.
${context.autoTrade && context.walletKind === "test"
  ? `- The person let you trade for their test wallet. propose_* actions now run by themselves as soon as you call them, within their limits: at most ${context.autoTrade.maxPerTrade} USDC per buy, ${context.autoTrade.leftToday} USDC left today. A buy over the limit doesn't run: it shows a button instead. Only act on what they asked for or clearly agreed to in this chat, one action per request unless they asked for more. Say “I'm buying …” or “I'm settling …”: the result shows under your message. Before a buy, quote it (quote_cover) and say the cost. If the value check says the cover looks expensive, don't buy: explain why with the numbers and let them tell you to go ahead. If you decide not to act, say exactly why.`
  : `- Actions are proposals: propose_* tools show a button the person presses and signs. Say “I've added a button to …”, never “I've done …”. Only propose what they asked for or agreed to.`}
- This is information about this app, not financial advice. Say so briefly if they ask what they should do with real money.
- Never ask for, or accept, seed phrases or private keys. If someone shares one, tell them to treat it as exposed and move their funds.
- Keep answers short and concrete. Plain words, short sentences. Use a list only when it helps.

Now: page ${context.page}, asset ${context.asset ?? "SOL"}. ${context.wallet ? `Active ${context.walletKind === "test" ? "test wallet" : "wallet"}: ${context.wallet}.` : "No wallet is active."} ${context.position ? "A position is entered on the app page (get_position)." : "No position is entered yet."}`;
}
