"use client";
import { friendlyError } from "@/lib/errors";
/**
 * Open a crash market from the browser: the same steps as the keeper's create-markets script.
 * Only the admin wallet can do this (the program refuses anyone else), so every market is set up
 * and settled the same way. Everyone else sees why, and can still trade, prove and settle.
 */
import { useEffect, useMemo, useState } from "react";
import { useConnection } from "@solana/wallet-adapter-react";
import { startingBps, strikePrice } from "@liqline/core";
import { dailyMarketId, marketName, readPythSol, type PythPrice } from "@liqline/markets";
import { IS_DEVNET, KEEPER_ADDRESS, explorer } from "@/lib/config";
import { useSigner } from "@/lib/wallet";
import { pct, usd } from "@/components/ShowMath";

const MAX_PRICE_AGE = 120;
const DURATIONS = [
  { secs: 86_400, label: "24 hours (daily market)" },
  ...(IS_DEVNET ? [{ secs: 420, label: "7 minutes (devnet test)" }] : []),
];

export default function AdminPage() {
  const { connection } = useConnection();
  const { publicKey, liqline } = useSigner();
  const isAdmin = publicKey?.toBase58() === KEEPER_ADDRESS;

  const [strikePct, setStrikePct] = useState(5);
  const [duration, setDuration] = useState(86_400);
  const [seed, setSeed] = useState("10");
  const [pyth, setPyth] = useState<PythPrice | null>(null);
  const [touch, setTouch] = useState<Record<string, { freq: number }> | null>(null);
  const [exists, setExists] = useState(false);
  const [busy, setBusy] = useState(false);
  const [result, setResult] = useState<{ ok: boolean; text: string; sig?: string } | null>(null);

  // Live price every 5 seconds; CoinGecko touch history once.
  useEffect(() => {
    const read = () => readPythSol(connection).then(setPyth).catch(() => {});
    void read();
    const t = setInterval(read, 5000);
    fetch("/api/market-data").then((r) => (r.ok ? r.json() : null)).then((b) => setTouch(b?.touch ?? null)).catch(() => {});
    return () => clearInterval(t);
  }, [connection]);

  const now = Math.floor(Date.now() / 1000);
  const daily = duration >= 86_400;
  const plan = useMemo(() => {
    const freq = touch?.[String(strikePct)]?.freq;
    if (!pyth || freq === undefined) return null;
    const strike = strikePrice(pyth.price, strikePct / 100);
    const endTs = now + duration;
    const name = (daily ? "" : "Test ") + marketName(strikePct, pyth.price, strike, endTs * 1000);
    return { strike, endTs, name, startBps: startingBps(freq), freq, age: now - pyth.publishTime };
  }, [pyth, touch, strikePct, duration, daily, now]);

  // A daily market's address comes from the date and strike: check if today's already exists.
  useEffect(() => {
    if (!liqline || !daily) return setExists(false);
    const market = liqline.pm.marketPda(dailyMarketId(new Date(), strikePct));
    connection.getAccountInfo(market).then((a) => setExists(!!a)).catch(() => setExists(false));
  }, [liqline, connection, daily, strikePct, result]);

  const seedUsdc = Number(seed);
  const problem =
    !publicKey ? "Connect the admin wallet." :
    !isAdmin ? "Only the admin wallet can open markets." :
    !plan ? "Loading the price and history…" :
    plan.age > MAX_PRICE_AGE ? `The Pyth price is ${plan.age}s old. Wait for a fresh one.` :
    !(seedUsdc >= 1) ? "Seed the pool with at least 1 USDC." :
    exists ? "Today's market for this strike is already open." : null;

  const create = async () => {
    if (!liqline || !plan || problem) return;
    setBusy(true); setResult(null);
    try {
      const marketId = daily ? dailyMarketId(new Date(), strikePct) : Math.floor(Math.random() * 2 ** 40) + 1;
      const { market, signature } = await liqline.create({ marketId, endTs: plan.endTs, name: plan.name, startBps: plan.startBps, strike: plan.strike, seedUsdc });
      setResult({ ok: true, text: `Opened ${market.toBase58().slice(0, 8)}…`, sig: signature });
    } catch (e) {
      setResult({ ok: false, text: friendlyError(e) });
    } finally { setBusy(false); }
  };

  return (
    <div className="space-y-6">
      <section>
        <h1 className="text-3xl sm:text-4xl">Open a market</h1>
        <p className="max-w-2xl text-muted">
          Each market asks whether SOL touches a price below today’s before it ends. The keeper bot opens one every day.
          You can also open one here, with the admin wallet.
        </p>
      </section>

      {!isAdmin && (
        <section className="card space-y-2 bg-sky/30">
          <h2 className="text-xl">Only the admin can open markets</h2>
          <p className="text-sm">
            Our program refuses anyone else. That keeps every market the same: strike from the live Pyth price, starting odds
            from a year of history, settled by the program. You can still trade in any market, prove a crash, and settle.
          </p>
          <p className="text-xs text-muted">Admin wallet: <a href={explorer("account", KEEPER_ADDRESS)} target="_blank" rel="noreferrer">{KEEPER_ADDRESS.slice(0, 6)}…</a>{publicKey && <> · you are {publicKey.toBase58().slice(0, 6)}…</>}</p>
        </section>
      )}

      <section className="card space-y-5">
        <h2 className="text-2xl">1. Choose</h2>
        <div className="grid gap-4 sm:grid-cols-3">
          <label className="space-y-1">
            <span className="label">Drop to cover</span>
            <select className="input" value={strikePct} onChange={(e) => setStrikePct(Number(e.target.value))}>
              <option value={5}>5% below today</option>
              <option value={10}>10% below today</option>
            </select>
          </label>
          <label className="space-y-1">
            <span className="label">Length</span>
            <select className="input" value={duration} onChange={(e) => setDuration(Number(e.target.value))}>
              {DURATIONS.map((d) => <option key={d.secs} value={d.secs}>{d.label}</option>)}
            </select>
          </label>
          <label className="space-y-1">
            <span className="label">Seed the pool (USDC)</span>
            <input className="input" inputMode="decimal" value={seed} onChange={(e) => setSeed(e.target.value)} />
          </label>
        </div>
      </section>

      <section className="card space-y-4">
        <h2 className="text-2xl">2. Check</h2>
        {plan ? (
          <dl className="grid gap-4 text-sm sm:grid-cols-2">
            <div><dt className="label">Question</dt><dd className="mt-1 font-semibold">{plan.name}</dd></div>
            <div><dt className="label">SOL now (Pyth)</dt><dd className="num mt-1 text-lg">{usd(pyth!.price)} <span className="text-xs text-muted">{plan.age}s old</span></dd></div>
            <div><dt className="label">Strike</dt><dd className="num mt-1 text-lg">{usd(plan.strike)}</dd></div>
            <div><dt className="label">Starting odds of YES</dt><dd className="num mt-1 text-lg">{pct(plan.startBps / 10_000)}</dd><dd className="text-xs text-muted">How often SOL fell {strikePct}% within a day last year · Data by CoinGecko API</dd></div>
            <div><dt className="label">Ends</dt><dd className="mt-1">{new Date(plan.endTs * 1000).toISOString().replace("T", " ").slice(0, 16)} UTC</dd></div>
            <div><dt className="label">You pay</dt><dd className="mt-1">{usd(seedUsdc || 0)} USDC into the pool, plus a little SOL for account rent. You collect the pool back after settling.</dd></div>
          </dl>
        ) : <p className="text-sm text-faint">Loading the price and history…</p>}
        {!daily && <p className="text-xs text-amber-dark">Test markets are named “Test …” and left out of Analytics.</p>}
      </section>

      <section className="card space-y-3">
        <h2 className="text-2xl">3. Open it</h2>
        <button className="btn" onClick={() => void create()} disabled={!!problem || busy}>{busy ? "Waiting for signature…" : "Open this market"}</button>
        {problem && <p className="text-sm text-muted">{problem}</p>}
        {result && (
          <p className={`text-sm ${result.ok ? "" : "text-rose-dark"}`}>
            {result.text}{result.sig && <> · <a href={explorer("tx", result.sig)} target="_blank" rel="noreferrer">view transaction</a> · <a href="/app">see it in the app</a></>}
          </p>
        )}
      </section>
    </div>
  );
}
