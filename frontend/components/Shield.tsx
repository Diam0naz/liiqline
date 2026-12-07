"use client";
import { friendlyError } from "@/lib/errors";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { collateralForLiquidationAt, hedgeShares, liquidationPrice, payoffCurve } from "@liqline/core";
import { GRACE_SECS, SOL_USD_FEED, quoteSwap, usdcForShares, type Liqline, type PythPrice } from "@liqline/markets";
import type { LiveMarket } from "@/lib/useMarkets";
import { explorer } from "@/lib/config";
import { PayoffChart } from "./PayoffChart";
import type { PositionInput } from "./PositionPanel";
import { ShowMath, pct, usd } from "./ShowMath";

export interface TouchHistory { hits: number; windows: number; freq: number; nonOverlapping: { hits: number; windows: number; freq: number; interval: { low: number; high: number } } }
interface Props {
  /** The asset these markets settle on: SOL, BTC or ETH. */
  asset: string;
  markets: LiveMarket[];
  /** Pyth's on-chain price for the asset, null if unreadable: only used to prove a crash. */
  pyth: PythPrice | null;
  /** The price cover is sized against (see lib/mark.ts); null if there is none. */
  price: number | null;
  position: PositionInput | null;
  history: Record<string, TouchHistory> | null;
  historyAt?: number;
  liqline: Liqline | null;
  usdcBalance: number;
  onDone(): void;
  /** Section heading: numbered in the step flow, plain when shown only for shares you hold. */
  title?: string;
  /** Markets claimed in this visit: their cards stay so the confirmation stays on screen. */
  claimed?: string[];
  onClaimed?(market: string): void;
}

/** Run a pool quote; on any error (for example the market just ended) return null instead of breaking the page. */
function safeQuote<T>(f: () => T): T | null {
  try { return f(); } catch { return null; }
}

/** Seconds since 1970, updated every second while a card is open. */
function useNow(active: boolean): number {
  const [now, setNow] = useState(() => Math.floor(Date.now() / 1000));
  useEffect(() => {
    if (!active) return;
    const id = setInterval(() => setNow(Math.floor(Date.now() / 1000)), 1000);
    return () => clearInterval(id);
  }, [active]);
  return now;
}

const span = (secs: number) => {
  const s = Math.max(0, Math.floor(secs));
  const d = Math.floor(s / 86400), h = Math.floor((s % 86400) / 3600), m = Math.floor((s % 3600) / 60), r = s % 60;
  const two = (n: number) => String(n).padStart(2, "0");
  return d ? `${d}d ${h}h ${two(m)}m` : h ? `${h}h ${two(m)}m ${two(r)}s` : `${m}m ${two(r)}s`;
};
const when = (ts: number) => new Date(ts * 1000).toLocaleString(undefined, { weekday: "short", hour: "2-digit", minute: "2-digit" });

/** The market's lifespan: a countdown and a bar from open to close. */
function Lifespan({ startTs, endTs, now, resolved }: { startTs: number; endTs: number; now: number; resolved: boolean }) {
  const total = Math.max(endTs - startTs, 1);
  const done = Math.min(Math.max((now - startTs) / total, 0), 1);
  const text = resolved ? "Settled"
    : now < endTs ? `Ends in ${span(endTs - now)}`
    : now < endTs + GRACE_SECS ? `Ended · settling opens in ${span(endTs + GRACE_SECS - now)}`
    : "Ended · ready to settle";
  return (
    <div className="space-y-1">
      <div className="flex flex-wrap items-baseline justify-between gap-2 text-sm">
        <span className="num font-semibold" aria-live="off">{text}</span>
        <span className="text-xs text-muted">Opened {when(startTs)} · closes {when(endTs)}</span>
      </div>
      <div className="h-2 overflow-hidden rounded-full border border-ink bg-white" role="progressbar" aria-label="Time passed in this market" aria-valuemin={0} aria-valuemax={100} aria-valuenow={Math.round(done * 100)}>
        <div className="h-full bg-mint-dark" style={{ width: `${done * 100}%` }} />
      </div>
    </div>
  );
}

/** Runs one transaction and reports the result with an explorer link. */
function useTx(onDone: () => void) {
  const [busy, setBusy] = useState<string | null>(null);
  const [msg, setMsg] = useState<{ ok: boolean; text: string; sig?: string } | null>(null);
  const run = async (label: string, f: () => Promise<string>) => {
    setBusy(label); setMsg(null);
    try {
      const sig = await f();
      setMsg({ ok: true, text: `${label}: confirmed`, sig });
      onDone();
    } catch (e) {
      setMsg({ ok: false, text: `${label} failed. ${friendlyError(e)}` });
    } finally { setBusy(null); }
  };
  return { busy, msg, run };
}

/** The value check from the server, by market address. Refreshed every minute; null until the first answer. */
interface ValueRow { yesPrice: number; fallNeeded: number; verdict: "cheap" | "fair" | "expensive"; words: string; history: { freq: number; low: number; high: number; windows: number; hits: number; horizonHours: number } }
/**
 * The value check for each open market, refreshed every minute. `refresh()` asks again now and a few seconds later,
 * past the CDN's short cache: after a trade the YES price moves, and the verdict must move with it.
 */
function useValues(asset: string): { values: Record<string, ValueRow> | null; refresh(): void } {
  const [values, setValues] = useState<Record<string, ValueRow> | null>(null);
  const loadRef = useRef<(fresh: boolean) => void>(() => {});
  useEffect(() => {
    let live = true;
    const timers: ReturnType<typeof setTimeout>[] = [];
    setValues(null);
    // SOL markets have their own route; the others are priced per asset on the "other" scope.
    const url = asset === "SOL" ? "/api/value" : "/api/value?scope=other";
    const load = (fresh: boolean) => fetch(fresh ? `${url}${url.includes("?") ? "&" : "?"}fresh=${Date.now()}` : url, fresh ? { cache: "no-store" } : undefined)
      .then((r) => r.ok ? r.json() : null).then((b: { values?: (ValueRow & { market: string; asset?: string })[] } | null) => {
        if (live && b?.values) setValues(Object.fromEntries(b.values.filter((v) => (v.asset ?? "SOL") === asset).map((v) => [v.market, v])));
      }).catch(() => {}); // the card just shows no verdict
    loadRef.current = (fresh) => { void load(fresh); if (fresh) timers.push(setTimeout(() => { if (live) void load(true); }, 5000)); };
    void load(false);
    const t = setInterval(() => void load(false), 60_000);
    return () => { live = false; clearInterval(t); timers.forEach(clearTimeout); };
  }, [asset]);
  return { values, refresh: useCallback(() => loadRef.current(true), []) };
}

/** A verdict priced against a YES price this far from the pool's live price is out of date. */
const STALE_GAP = 0.01;

const VERDICT_STYLE = { cheap: "bg-mint", fair: "bg-sky", expensive: "bg-rose" } as const;

export function Shield(props: Props) {
  // Which cards are open, by market address. Kept here so a card that gets rebuilt stays as the person left it.
  const [opened, setOpened] = useState<Record<string, boolean>>({});
  const isOpen = (m: LiveMarket, byDefault: boolean) => opened[m.crash.market.toBase58()] ?? byDefault;
  const toggle = (m: LiveMarket, byDefault: boolean) => setOpened((o) => ({ ...o, [m.crash.market.toBase58()]: !(o[m.crash.market.toBase58()] ?? byDefault) }));
  const { values, refresh } = useValues(props.asset);
  // After any trade, prove or settle: reload the markets (the page's onDone) and the value checks.
  const onDone = () => { props.onDone(); refresh(); };
  const open = props.markets.filter((m) => !m.account.resolved);
  const held = props.markets.filter((m) => m.account.resolved && (m.yes > 0 || m.no > 0 || props.claimed?.includes(m.crash.market.toBase58())));
  return (
    <section className="card space-y-4">
      <h2 className="text-2xl">{props.title ?? "3. Cover a crash"}</h2>
      <p className="text-sm text-muted">
        Each card below is a market. It asks: will {props.asset} touch the strike price before the market closes? YES pays 1 USDC per share if it does. Open a card to trade.
        Settled on-chain from signed Pyth prices: nobody picks the winner.
      </p>
      {open.length === 0 && (props.markets.length === 0
        ? <p className="text-sm text-faint">Liqline doesn’t run {props.asset} cover markets yet, so there is nothing to buy here. Your risk above still works.</p>
        : <p className="text-sm text-faint">No open {props.asset} markets right now. A new one opens every day at 14:00 UTC.</p>)}
      {open.map((m, i) => { const d = i === 0 || m.yes > 0 || m.no > 0; return <MarketCard key={m.crash.market.toBase58()} m={m} {...props} onDone={onDone} value={values?.[m.crash.market.toBase58()]} isOpen={isOpen(m, d)} onToggle={() => toggle(m, d)} />; })}
      {held.length > 0 && (
        <div className="space-y-3">
          <h3 className="font-semibold">Settled markets you hold</h3>
          {held.map((m) => <MarketCard key={m.crash.market.toBase58()} m={m} {...props} onDone={onDone} isOpen={isOpen(m, true)} onToggle={() => toggle(m, true)} />)}
        </div>
      )}
    </section>
  );
}

function MarketCard({ m, asset, pyth, price, position, history, historyAt, liqline, usdcBalance, onDone, onClaimed, isOpen, onToggle, value }: Props & { m: LiveMarket; isOpen: boolean; onToggle(): void; value?: ValueRow }) {
  const { busy, msg, run } = useTx(onDone);
  const now = useNow(!m.account.resolved);
  const bodyId = `market-${m.crash.market.toBase58()}`;
  const { crash, account, state } = m;
  const strike = crash.strike;
  // Same rule as the pool: a market is over at its end second. Pricing below uses this card's clock too,
  // so the pool helpers can never see an ended market the card still treats as open (they throw on that).
  const ended = now >= crash.endTs;
  const settleable = !account.resolved && now > crash.endTs + GRACE_SECS;
  // The program's rule: SOL/USD proves with the price itself; other feeds need price + confidence at or under the strike.
  const proof = pyth ? (crash.feed === SOL_USD_FEED ? pyth.price : pyth.price + pyth.conf) : Infinity;
  const canProve = !!pyth && !crash.touched && !account.resolved && proof <= strike && pyth.publishTime >= crash.startTs && pyth.publishTime <= crash.endTs;
  const hist = m.strikePct !== null ? history?.[String(m.strikePct)] : undefined;

  // Suggested hedge: cover the further loss from today's Pyth price down to the strike (longs only).
  const suggested = position && price !== null ? hedgeShares(position, price, strike) : 0;
  const [sharesText, setSharesText] = useState<string>("");
  const shares = sharesText === "" ? suggested : Number(sharesText);
  const quote = useMemo(() => safeQuote(() => {
    if (ended || account.resolved || !(shares > 0)) return null;
    const usdcIn = usdcForShares(account, "yes", Math.round(shares * 1e6), now);
    if (usdcIn === null) return { usdcIn: null } as const;
    const q = quoteSwap(account, "usdcToYes", usdcIn, now);
    return { usdcIn, q } as const;
  }) ?? null, [account, shares, ended]); // eslint-disable-line react-hooks/exhaustive-deps
  const cost = quote?.usdcIn ? quote.usdcIn / 1e6 : 0;
  const cashOut = m.yes > 0 && !ended && !account.resolved && !crash.touched ? safeQuote(() => quoteSwap(account, "yesToUsdc", m.yes, now)) : null;
  // The local quote drifts when a pool is near 0% or 100%: show what the program would really pay.
  const [cashOutReal, setCashOutReal] = useState<number | null>(null);
  const sellable = !!cashOut && !!liqline;
  useEffect(() => {
    if (!sellable) { setCashOutReal(null); return; }
    let live = true;
    liqline!.simulateSwap(crash.market, "yesToUsdc", m.yes).then((v) => { if (live) setCashOutReal(v); }).catch(() => { if (live) setCashOutReal(null); });
    return () => { live = false; };
  }, [sellable, liqline, crash.market, m.yes, account]);

  const winnings = account.resolved ? (account.winningSide === 1 ? m.yes : m.no) : 0;
  const curve = position && price !== null && quote?.usdcIn ? payoffCurve(position, price, strike, shares, cost) : null;
  const status = account.resolved ? (account.winningSide === 1 ? "Settled YES" : "Settled NO") : crash.touched ? (settleable ? "Touched: ready to settle YES" : "Touched: YES will win") : settleable ? "Ended: ready to settle" : ended ? "Ended, settling soon" : "Open";

  return (
    <article className="rounded-xl border-2 border-ink bg-cream shadow-[4px_4px_0_0_#000]">
      <button type="button" className="flex w-full items-start gap-3 p-4 text-left" aria-expanded={isOpen} aria-controls={bodyId} onClick={onToggle}>
        <span className="tag shrink-0">Market</span>
        <span className="min-w-0 flex-1 space-y-1">
          <span className="block font-semibold">
            Will {asset} touch <span className="num">{usd(strike)}</span> before {when(crash.endTs)}?
            {m.strikePct !== null && <span className="font-normal text-muted"> (−{m.strikePct}%{m.s0 !== null && <> from {usd(m.s0)}</>})</span>}
          </span>
          <span className="block text-sm text-muted">
            {status}{!account.resolved && <> · YES <span className="num">{pct(state.price)}</span></>}
            {(m.yes > 0 || m.no > 0) && <> · you hold <span className="num">{((m.yes || m.no) / 1e6).toFixed(2)}</span> {m.yes > 0 ? "YES" : "NO"}</>}
          </span>
        </span>
        <span aria-hidden className="num shrink-0 text-xl leading-none">{isOpen ? "−" : "+"}</span>
        <span className="sr-only">{isOpen ? "Close this market" : "Open this market"}</span>
      </button>
      <div className="px-4 pb-3"><Lifespan startTs={crash.startTs} endTs={crash.endTs} now={now} resolved={account.resolved} /></div>

      <div id={bodyId} hidden={!isOpen} className="space-y-4 border-t-2 border-ink p-4">
      <p className="text-xs text-muted">Market account: <a href={explorer("account", crash.market.toBase58())} target="_blank" rel="noreferrer" className="num">{crash.market.toBase58().slice(0, 8)}…</a> (Solscan)</p>

      <div className="grid gap-3 sm:grid-cols-2">
        <div>
          <p className="label">Market price of YES</p>
          <p className="num text-xl">{pct(state.price)}</p>
          <ShowMath info={{ formula: "P = Φ((y − x) / L_eff), reserves rescaled to now", inputs: { x: state.x.toFixed(0), y: state.y.toFixed(0), L_eff: state.lEff.toFixed(0) }, source: "pm-AMM market account (chain)" }} />
        </div>
        {m.strikePct !== null && <div>
          <p className="label">How often a −{m.strikePct}% touch happened · Data by CoinGecko API</p>
          {hist ? (
            <>
              <p className="num text-xl">{pct(hist.freq)} <span className="text-sm text-muted">(range {pct(hist.nonOverlapping.interval.low)}–{pct(hist.nonOverlapping.interval.high)})</span></p>
              <ShowMath info={{ formula: "hits / windows over hourly closes; range = Wilson 95% on non-overlapping days", inputs: { hits: hist.hits, windows: hist.windows, "separate days": `${hist.nonOverlapping.hits}/${hist.nonOverlapping.windows}` }, source: `CoinGecko hourly ${asset}/USD, last 365 days`, at: historyAt }} />
              <p className="text-xs text-faint">Hourly prices miss quick drops, so the real rate is likely higher.</p>
            </>
          ) : <p className="text-sm text-faint">{history ? "History unavailable." : "Loading history…"}</p>}
        </div>}
      </div>

      {value && !account.resolved && !ended && !crash.touched && Math.abs(value.yesPrice - state.price) > STALE_GAP && (
        <div className="rounded-lg border-2 border-ink bg-cream p-3 text-sm">
          <p className="flex flex-wrap items-center gap-2"><span className="label">Value check</span><span className="tag">Updating</span></p>
          <p className="mt-1 text-muted">The YES price just moved to {pct(state.price)}. The value check is being worked out again at the new price.</p>
        </div>
      )}
      {value && !account.resolved && !ended && !crash.touched && Math.abs(value.yesPrice - state.price) <= STALE_GAP && (
        <div className="rounded-lg border-2 border-ink bg-cream p-3 text-sm">
          <p className="flex flex-wrap items-center gap-2"><span className="label">Value check</span><span className={`tag ${VERDICT_STYLE[value.verdict]}`}>Price {value.verdict}</span></p>
          <p className="mt-1">{value.words}</p>
          <ShowMath info={{ formula: `share of past windows of the time left in which ${asset} fell as far as this line is below the live price; range = Wilson 95% on non-overlapping windows`, inputs: { "fall needed": pct(value.fallNeeded), "window (hours)": value.history.horizonHours, hits: value.history.hits, windows: value.history.windows }, source: `Data by CoinGecko API (hourly ${asset}/USD, last 365 days); Pyth ${asset}/USD for the live price` }} />
        </div>
      )}

      {!account.resolved && !ended && crash.touched && (
        <p className="rounded-lg border-2 border-ink bg-sun/40 p-3 text-sm">
          The crash is proven, so this market will settle YES. Trading is closed here: YES shares pay 1 USDC each once it settles,
          5 minutes after it ends{m.yes > 0 ? ". Keep yours and claim then." : "."}
        </p>
      )}
      {!account.resolved && !ended && !crash.touched && (
        <div className="space-y-3">
          {position && position.side === "short" && <p className="text-sm text-muted">You are short: a crash makes you money, so you do not need this cover.</p>}
          {position && position.side === "long" && (
            <p className="text-sm text-muted">
              {suggested > 0
                ? <>Suggested size: {suggested.toFixed(2)} shares, what your position would lose from today’s price ({usd(price ?? 0)}) down to {usd(strike)}, and no more than the equity it has left. A loss you already have isn’t covered.</>
                : price !== null && price <= strike
                  ? <>{asset} is already at or below {usd(strike)}, so there is no further fall to cover here.</>
                  : <>Your position has no equity left to lose before {usd(strike)}, so the suggested size is 0.</>}
            </p>
          )}
          <div className="flex flex-wrap items-end gap-3">
            <label className="space-y-1">
              <span className="label">YES shares (1 USDC each if {asset} touches)</span>
              <input className="input w-40" inputMode="decimal" value={sharesText === "" ? suggested.toFixed(2) : sharesText} onChange={(e) => setSharesText(e.target.value)} />
            </label>
            <div className="text-sm">
              {quote === null ? null : quote.usdcIn === null ? <span className="text-amber-dark">The pool is too small for that many shares.</span> : (
                <>
                  Cost <span className="num">{usd(cost)}</span> · pays <span className="num">{usd(shares)}</span> if touched · average <span className="num">{pct(cost / shares)}</span> a share
                  <ShowMath info={{ formula: "smallest USDC in whose exact pool quote ≥ shares (2% fee and slippage included)", inputs: { shares, "USDC in": cost, "quoted shares": quote.q.out / 1e6, fee: quote.q.fee / 1e6 }, source: "pm-AMM pool, quoted now" }} />
                </>
              )}
            </div>
            <button className="btn" disabled={!liqline || !quote?.usdcIn || cost > usdcBalance || !!busy}
              onClick={() => quote?.usdcIn && run("Buy YES", () => liqline!.swap(crash.market, "usdcToYes", quote.usdcIn))}>
              {busy === "Buy YES" ? "Buying…" : "Buy cover"}
            </button>
          </div>
          {quote?.usdcIn && cost / shares > 1.5 * state.price + 0.02 && (
            <p className="text-sm text-amber-dark">
              This pool is small: buying {shares.toFixed(2)} shares pushes the price from {pct(state.price)} to an average of {pct(cost / shares)} a share. Buy fewer shares, or wait for more liquidity.
            </p>
          )}
          {!liqline && <p className="text-xs text-faint">Connect a wallet or use a test wallet to trade.</p>}
          {liqline && cost > usdcBalance && <p className="text-xs text-amber-dark">Not enough USDC ({usd(usdcBalance)}).</p>}
          {position && position.side === "long" && <Alternatives asset={asset} p={position} strike={strike} hedgeCost={cost} />}
          {curve && price !== null && <PayoffChart points={curve} strike={strike} mark={price} />}
        </div>
      )}

      <div className="flex flex-wrap gap-2">
        {cashOut && cashOut.out > 0 && (
          <button className="btn-ghost" disabled={!liqline || !!busy} onClick={() => run("Cash out", () => liqline!.swap(crash.market, "yesToUsdc", m.yes))}>
            Cash out {(m.yes / 1e6).toFixed(2)} YES for ~{usd((cashOutReal ?? cashOut.out) / 1e6)}
          </button>
        )}
        {canProve && (
          <button className="btn" disabled={!liqline || !!busy} onClick={() => run("Prove the crash", () => liqline!.recordTouch(crash.market, crash.feed))}>
            Prove the crash: Pyth shows {usd(pyth!.price)}
          </button>
        )}
        {settleable && (
          <button className="btn-ghost" disabled={!liqline || !!busy} onClick={() => run("Settle", () => liqline!.resolve(crash.market))}>Settle this market</button>
        )}
        {account.resolved && winnings > 0 && (
          <button className="btn" disabled={!liqline || !!busy} onClick={() => { onClaimed?.(crash.market.toBase58()); void run("Claim", () => liqline!.pm.send.claimWinnings(crash.market)); }}>
            Claim {usd(winnings / 1e6)}
          </button>
        )}
        {account.resolved && winnings === 0 && (m.yes > 0 || m.no > 0) && (
          <p className="text-sm text-muted">
            This market settled {account.winningSide === 1 ? "YES" : "NO"}, so your {account.winningSide === 1 ? "NO" : "YES"} shares pay nothing. There is nothing to claim.
          </p>
        )}
      </div>
      {(canProve || settleable) && <p className="text-xs text-faint">Anyone can send these: our bot does too, but it does not have to be us.</p>}
      {m.yes > 0 && <p className="text-xs text-faint">You hold <span className="num">{(m.yes / 1e6).toFixed(2)}</span> YES.</p>}
      </div>
      {/* Outside the collapsible body so a result stays visible even if the card is closed. */}
      {msg && <p className={`px-4 pb-4 text-sm ${msg.ok ? "text-mint-dark" : "text-rose-dark"}`}>{msg.text}{msg.sig && <> · <a href={explorer("tx", msg.sig)} target="_blank" rel="noreferrer">view</a></>}</p>}
    </article>
  );
}

function Alternatives({ asset, p, strike, hedgeCost }: { asset: string; p: PositionInput; strike: number; hedgeCost: number }) {
  const reduced = { ...p, size: p.size * 0.7, collateral: p.collateral };
  const liqReduced = liquidationPrice(reduced, p.margin);
  const addCollateral = collateralForLiquidationAt(p, p.margin, strike);
  return (
    <div className="grid gap-2 text-sm sm:grid-cols-3">
      <div className="rounded-md panel">
        <p className="label">Buy cover</p>
        <p className="num">{usd(hedgeCost)} spent</p>
        <p className="text-xs text-faint">Keep your position. Lost if {asset} does not touch.</p>
      </div>
      <div className="rounded-md panel">
        <p className="label">Cut size by 30%</p>
        <p className="num">liquidation {liqReduced === null ? "none" : usd(liqReduced)}</p>
        <ShowMath info={{ formula: "(0.7q·E − C) / (0.7q·(1 − m)), estimate", inputs: { q: p.size, E: p.entry, C: p.collateral, m: p.margin }, source: "your position" }} />
      </div>
      <div className="rounded-md panel">
        <p className="label">Add collateral</p>
        {addCollateral > 0 ? (
          <>
            <p className="num">{usd(addCollateral)} more</p>
            <p className="text-xs text-faint">Moves liquidation down to the strike (estimate). Locked, not spent.</p>
          </>
        ) : (
          <p className="text-xs text-muted">Not needed: your liquidation price is already below the strike. You still lose money on the way down.</p>
        )}
        <ShowMath info={{ formula: "q·E − K·q·(1 − m) − C", inputs: { q: p.size, E: p.entry, K: strike, C: p.collateral, m: p.margin }, source: "your position" }} />
      </div>
    </div>
  );
}
