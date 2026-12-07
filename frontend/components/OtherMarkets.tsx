"use client";
/**
 * Crash markets on assets other than SOL: BTC, ETH and tokenized stocks (xStocks), each settled on its own Pyth feed.
 * Shows, for every market, whether Pyth's on-chain price is updating (a crash can only be proven while it is),
 * the value check against that asset's own history, and plain notes on how it settles.
 */
import { useEffect, useMemo, useRef, useState } from "react";
import { useConnection } from "@solana/wallet-adapter-react";
import { FEED_ASSETS, GRACE_SECS, assetOfFeed, decodePythPrice, pushFeedAccount, quoteSwap, type FeedAsset, type Liqline, type PythPrice } from "@liqline/markets";
import { friendlyError } from "@/lib/errors";
import { explorer } from "@/lib/config";
import type { LiveMarket } from "@/lib/useMarkets";
import { pct, usd } from "./ShowMath";

/** A Pyth price older than this can't be counted on to prove a crash in time. */
const LIVE_SECS = 600;
const VERDICT_STYLE = { cheap: "bg-mint", fair: "bg-sky", expensive: "bg-rose" } as const;
interface ValueRow { market: string; yesPrice: number; verdict: "cheap" | "fair" | "expensive"; words: string }
/** A verdict priced against a YES price this far from the pool's live price is out of date. */
const STALE_GAP = 0.01;

const age = (s: number) => (s < 120 ? `${Math.round(s)} s` : s < 7200 ? `${Math.round(s / 60)} min` : s < 172_800 ? `${Math.round(s / 3600)} h` : `${Math.round(s / 86_400)} days`);
const when = (ts: number) => new Date(ts * 1000).toLocaleString(undefined, { weekday: "short", hour: "2-digit", minute: "2-digit" });

function useNow(): number {
  const [now, setNow] = useState(() => Math.floor(Date.now() / 1000));
  useEffect(() => { const t = setInterval(() => setNow(Math.floor(Date.now() / 1000)), 1000); return () => clearInterval(t); }, []);
  return now;
}

/** The plain-language rules for a market on this asset. */
export function settleNotes(a: FeedAsset): string[] {
  const notes = [
    `Settles on Pyth's ${a.symbol}/USD price, checked by our Solana program. A crash counts only if a fully verified Pyth price published while the market is open is at or below the line, with Pyth's whole confidence band below it too, so one thin trade can't settle it.`,
    "A crash can be proven only while Pyth's on-chain price for this asset is updating. If it stops, the keeper checks CoinGecko before settling NO, and holds the market for a person to look at if CoinGecko's prices reached the line.",
  ];
  if (a.kind === "stock") notes.splice(1, 0,
    `${a.symbol} is a token on Solana that tracks the share and trades every day, around the clock. Pyth prices the token itself, so a weekend fall in the token counts. The share trades only in US market hours, so on nights and weekends the token can move on less trading, and can jump when the market opens.`);
  return notes;
}

/** Pyth's on-chain price age for every asset in the registry: which markets could prove a crash right now. */
function FeedStatus() {
  const { connection } = useConnection();
  const [prices, setPrices] = useState<(PythPrice | null)[] | null>(null);
  const now = useNow();
  useEffect(() => {
    let live = true;
    const load = () => connection.getMultipleAccountsInfo(FEED_ASSETS.map((a) => pushFeedAccount(a.feed)))
      .then((infos) => { if (live) setPrices(infos.map((i) => { try { return i ? decodePythPrice(i.data) : null; } catch { return null; } })); })
      .catch(() => {});
    void load();
    const t = setInterval(load, 30_000);
    return () => { live = false; clearInterval(t); };
  }, [connection]);
  return (
    <details className="rounded-lg border-2 border-ink bg-cream p-3 text-sm">
      <summary className="cursor-pointer font-semibold">Which assets can have a market right now</summary>
      <p className="mt-2 text-muted">A market can prove a crash only while Pyth&apos;s on-chain price for its asset is updating on this network. The keeper opens markets only for assets marked live.</p>
      <table className="mt-2 w-full text-left">
        <thead><tr className="label"><th className="py-1">Asset</th><th>Pyth price</th><th>Updated</th><th>Status</th></tr></thead>
        <tbody>
          {FEED_ASSETS.map((a, i) => {
            const p = prices?.[i];
            const isLive = !!p && p.full && now - p.publishTime <= LIVE_SECS;
            return (
              <tr key={a.symbol} className="border-t border-ink/20">
                <td className="py-1">{a.symbol} <span className="text-muted">· {a.kind === "stock" ? "tokenized stock" : "crypto"}</span></td>
                <td className="num">{p ? usd(p.price) : "—"}</td>
                <td className="num">{p ? `${age(now - p.publishTime)} ago` : prices ? "no account" : "…"}</td>
                <td>{isLive ? <span className="tag bg-mint">live</span> : <span className="tag bg-rose">{prices ? "not updating" : "…"}</span>}</td>
              </tr>
            );
          })}
        </tbody>
      </table>
    </details>
  );
}

export function OtherMarkets({ markets, feeds, liqline, usdcBalance, onDone }: {
  markets: LiveMarket[]; feeds: Record<string, PythPrice | null>; liqline: Liqline | null; usdcBalance: number; onDone(): void;
}) {
  const [values, setValues] = useState<Record<string, ValueRow>>({});
  const refresh = useRef<() => void>(() => {});
  useEffect(() => {
    let live = true;
    const timers: ReturnType<typeof setTimeout>[] = [];
    // fresh: past the CDN's short cache, right after a trade moved the YES price.
    const load = (fresh = false) => fetch(fresh ? `/api/value?scope=other&fresh=${Date.now()}` : "/api/value?scope=other", fresh ? { cache: "no-store" } : undefined)
      .then((r) => (r.ok ? r.json() : null)).then((b: { values?: ValueRow[] } | null) => {
        if (live && b?.values) setValues(Object.fromEntries(b.values.map((v) => [v.market, v])));
      }).catch(() => {});
    refresh.current = () => { void load(true); timers.push(setTimeout(() => { if (live) void load(true); }, 5000)); };
    void load();
    const t = setInterval(() => void load(), 60_000);
    return () => { live = false; clearInterval(t); timers.forEach(clearTimeout); };
  }, []);
  const done = () => { onDone(); refresh.current(); };
  const open = markets.filter((m) => !m.account.resolved);
  const held = markets.filter((m) => m.account.resolved && (m.yes > 0 || m.no > 0));
  return (
    <section className="card space-y-4" aria-labelledby="other-title">
      <h2 id="other-title" className="text-2xl">Crash markets on other assets</h2>
      <p className="text-sm text-muted">
        The same kind of market as SOL&apos;s, on BTC, ETH or a tokenized stock: will it touch the line before the market closes? YES pays 1 USDC per share if it does.
        Each one settles on its own Pyth price feed, fixed when the market opens.
      </p>
      <FeedStatus />
      {open.length === 0 && <p className="text-sm text-faint">No markets on other assets are open right now.</p>}
      {open.map((m) => <Card key={m.crash.market.toBase58()} m={m} price={feeds[m.crash.feed] ?? null} value={values[m.crash.market.toBase58()]} liqline={liqline} usdcBalance={usdcBalance} onDone={done} />)}
      {held.length > 0 && (
        <div className="space-y-3">
          <h3 className="font-semibold">Settled markets you hold</h3>
          {held.map((m) => <Card key={m.crash.market.toBase58()} m={m} price={feeds[m.crash.feed] ?? null} liqline={liqline} usdcBalance={usdcBalance} onDone={done} />)}
        </div>
      )}
    </section>
  );
}

function Card({ m, price, value, liqline, usdcBalance, onDone }: { m: LiveMarket; price: PythPrice | null; value?: ValueRow; liqline: Liqline | null; usdcBalance: number; onDone(): void }) {
  const { crash, account, state } = m;
  const a = assetOfFeed(crash.feed);
  const now = useNow();
  const [amount, setAmount] = useState("1");
  const [busy, setBusy] = useState<string | null>(null);
  const [msg, setMsg] = useState<{ ok: boolean; text: string; sig?: string } | null>(null);
  const run = async (label: string, f: () => Promise<string>) => {
    setBusy(label); setMsg(null);
    try { const sig = await f(); setMsg({ ok: true, text: `${label}: confirmed`, sig }); onDone(); }
    catch (e) { setMsg({ ok: false, text: `${label} failed. ${friendlyError(e)}` }); }
    finally { setBusy(null); }
  };

  const ended = now >= crash.endTs;
  const priceAge = price ? now - price.publishTime : null;
  const isLive = priceAge !== null && priceAge <= LIVE_SECS;
  const high = price ? price.price + price.conf : null; // what the program compares
  const provable = !crash.touched && !ended && !!price && isLive && price.publishTime >= crash.startTs && high! <= crash.strike;
  const fall = price ? (price.price - crash.strike) / price.price : null;
  const usdcIn = Math.round(Number(amount) * 1e6);
  const quote = useMemo(() => {
    if (!(usdcIn > 0) || crash.touched || ended || account.resolved) return null;
    try { return quoteSwap(account, "usdcToYes", usdcIn, now); } catch { return null; }
  }, [usdcIn, crash.touched, ended, account, now]);
  const status = account.resolved ? `Settled ${account.winningSide === 1 ? "YES" : "NO"}` : crash.touched ? "Crash proven: settles YES" : ended ? "Ended: settling" : `Open until ${when(crash.endTs)}`;

  return (
    <article className="space-y-3 rounded-xl border-2 border-ink bg-cream p-4 shadow-[4px_4px_0_0_#000]">
      <header className="space-y-1">
        <p className="flex flex-wrap items-center gap-2">
          <span className="tag">{a.kind === "stock" ? "Tokenized stock" : "Crypto"}</span>
          <span className="font-semibold">Will {a.symbol} touch <span className="num">{usd(crash.strike)}</span> before {when(crash.endTs)}?</span>
        </p>
        <p className="text-sm text-muted">{status}{!account.resolved && <> · YES <span className="num">{pct(state.price)}</span></>}
          {(m.yes > 0 || m.no > 0) && <> · you hold <span className="num">{((m.yes || m.no) / 1e6).toFixed(2)}</span> {m.yes > 0 ? "YES" : "NO"}</>}</p>
      </header>

      <dl className="grid gap-3 sm:grid-cols-3">
        <div><dt className="label">{a.symbol} now (Pyth)</dt><dd className="num mt-1 text-lg">{price ? usd(price.price) : "—"}</dd>
          <dd className="text-xs">{priceAge === null ? "No price account" : isLive ? <span className="text-muted">updated {age(priceAge)} ago</span> : <span className="text-rose-dark">not updating: last price {age(priceAge)} ago, so a crash can&apos;t be proven right now</span>}</dd></div>
        <div><dt className="label">Fall to the line</dt><dd className="num mt-1 text-lg">{fall === null ? "—" : fall <= 0 ? "at or below" : pct(fall)}</dd></div>
        <div><dt className="label">Market account</dt><dd className="mt-1 text-sm"><a className="num" href={explorer("account", crash.market.toBase58())} target="_blank" rel="noreferrer">{crash.market.toBase58().slice(0, 8)}…</a></dd></div>
      </dl>

      {value && !account.resolved && Math.abs(value.yesPrice - state.price) > STALE_GAP && (
        <div className="rounded-lg border-2 border-ink p-3 text-sm">
          <p className="flex flex-wrap items-center gap-2"><span className="label">Value check</span><span className="tag">Updating</span></p>
          <p className="mt-1 text-muted">The YES price just moved to {pct(state.price)}. The value check is being worked out again at the new price.</p>
        </div>
      )}
      {value && Math.abs(value.yesPrice - state.price) <= STALE_GAP && (
        <div className="rounded-lg border-2 border-ink p-3 text-sm">
          <p className="flex flex-wrap items-center gap-2"><span className="label">Value check</span><span className={`tag ${VERDICT_STYLE[value.verdict]}`}>Price {value.verdict}</span></p>
          <p className="mt-1">{value.words}</p>
          <p className="mt-1 text-xs text-muted">Data by CoinGecko API: hourly {a.symbol}/USD prices, last 365 days.</p>
        </div>
      )}

      {!account.resolved && !crash.touched && !ended && !isLive && (
        <p className="rounded-lg border-2 border-ink bg-sun/40 p-3 text-sm">Buying is off while Pyth&apos;s price for {a.symbol} isn&apos;t updating: no crash could be proven, so YES couldn&apos;t pay out. It comes back when the price does.</p>
      )}
      {!account.resolved && !crash.touched && !ended && isLive && (
        <form className="flex flex-wrap items-end gap-2" onSubmit={(e) => { e.preventDefault(); if (quote) void run("Buy YES", () => liqline!.swap(crash.market, "usdcToYes", usdcIn)); }}>
          <label className="flex flex-col gap-1 text-sm font-semibold">Spend (USDC)
            <input className="input w-28" inputMode="decimal" value={amount} onChange={(e) => setAmount(e.target.value)} />
          </label>
          <button className="btn" disabled={!liqline || !quote || Number(amount) > usdcBalance || !!busy}>{busy === "Buy YES" ? "Buying…" : "Buy YES"}</button>
          {quote && <span className="text-sm text-muted">about <span className="num">{(quote.out / 1e6).toFixed(2)}</span> YES, paying <span className="num">{(quote.out / 1e6).toFixed(2)}</span> USDC if {a.symbol} touches {usd(crash.strike)}</span>}
          {!liqline && <span className="text-xs text-faint">Connect a wallet, or use a test wallet on the app page, to trade.</span>}
          {liqline && Number(amount) > usdcBalance && <span className="text-xs text-amber-dark">Not enough USDC ({usd(usdcBalance)}).</span>}
        </form>
      )}
      {provable && (
        <button className="btn" disabled={!liqline || !!busy} onClick={() => run("Prove the crash", () => liqline!.recordTouch(crash.market, crash.feed))}>Prove the crash</button>
      )}
      {!account.resolved && now > crash.endTs + GRACE_SECS && (
        <button className="btn-ghost" disabled={!liqline || !!busy} onClick={() => run("Settle", () => liqline!.resolve(crash.market))}>Settle this market</button>
      )}
      {account.resolved && ((account.winningSide === 1 && m.yes > 0) || (account.winningSide === 2 && m.no > 0)) && (
        <button className="btn" disabled={!liqline || !!busy} onClick={() => run("Claim", () => liqline!.pm.send.claimWinnings(crash.market))}>Claim {((account.winningSide === 1 ? m.yes : m.no) / 1e6).toFixed(2)} USDC</button>
      )}
      {msg && <p role="status" className={`text-sm ${msg.ok ? "" : "text-rose-dark"}`}>{msg.text}{msg.sig && <> · <a href={explorer("tx", msg.sig)} target="_blank" rel="noreferrer">view</a></>}</p>}

      <details className="text-sm">
        <summary className="cursor-pointer font-semibold">How this market settles</summary>
        <ul className="mt-2 list-disc space-y-1 pl-5 text-muted">{settleNotes(a).map((n) => <li key={n}>{n}</li>)}</ul>
      </details>
    </article>
  );
}
