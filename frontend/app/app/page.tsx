"use client";
import { friendlyError } from "@/lib/errors";
import { useEffect, useMemo, useState } from "react";
import { PERP_ASSETS, type PerpAsset } from "@liqline/data";
import { FEED_ASSETS } from "@liqline/markets";
import { pickMark } from "@/lib/mark";
import { PositionPanel } from "@/components/PositionPanel";
import { RiskCard, type FundingData } from "@/components/RiskCard";
import { Shield, type TouchHistory } from "@/components/Shield";
import { usd } from "@/components/ShowMath";
import { useMarkets } from "@/lib/useMarkets";
import { useBurner, useSigner } from "@/lib/wallet";
import { VaultPanel } from "@/components/VaultPanel";
import { Guide } from "@/components/Guide";
import { usePosition } from "@/lib/position";
import { FAUCET, IS_DEVNET } from "@/lib/config";
import { useConnection } from "@solana/wallet-adapter-react";

interface MarketData { at: number; to: number; asset: PerpAsset; lastPrice: number | null; touch: Record<string, TouchHistory>; funding: FundingData; error?: string }
const feedOf = (a: PerpAsset) => FEED_ASSETS.find((f) => f.symbol === a)!.feed;

export default function Home() {
  const signer = useSigner();
  const { asset, setAsset, position, setPosition } = usePosition();
  // Arriving with ?asset=BTC (from the checkup page, say): start on that asset.
  useEffect(() => {
    const a = new URLSearchParams(window.location.search).get("asset")?.toUpperCase();
    if (a && (PERP_ASSETS as readonly string[]).includes(a)) setAsset(a as PerpAsset);
  }, [setAsset]);
  const { data, error, reload } = useMarkets(signer.publicKey, asset === "SOL" ? "sol" : feedOf(asset));
  const burner = useBurner();
  useEffect(() => { if (burner.status === "ready") void reload(); }, [burner.status, reload]);
  // Markets claimed in this visit keep their card, so "Claim: confirmed" stays on screen after the shares are gone.
  const [claimed, setClaimed] = useState<string[]>([]);
  const holds = !!data?.markets.some((m) => m.yes > 0 || m.no > 0) || claimed.length > 0;
  const [md, setMd] = useState<MarketData | null>(null);
  const [mdError, setMdError] = useState<string | null>(null);
  const { connection } = useConnection();
  const [funding, setFunding] = useState<string | null>(null);

  // Devnet only: a connected wallet (not our test wallet) can ask for test USDC and a little SOL for fees.
  async function fund() {
    if (!signer.publicKey) return;
    const wallet = signer.publicKey.toBase58();
    setFunding("Asking the faucets…");
    const ask = async (url: string, body: object, name: string) => {
      try {
        const res = await fetch(url, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body) });
        const out = (await res.json().catch(() => ({ error: `the server answered ${res.status}` }))) as { signature?: string; error?: string };
        if (!res.ok) throw new Error(out.error ?? `${res.status}`);
        if (out.signature) await connection.confirmTransaction(out.signature, "confirmed");
        return null;
      } catch (e) {
        return `${name}: ${friendlyError(e)}`;
      }
    };
    const errors = (await Promise.all([
      data && data.usdc > 0 ? null : ask(FAUCET, { wallet, role: "player" }, "USDC faucet"),
      data && data.sol >= 0.005 ? null : ask("/api/sponsor", { wallet }, "SOL for fees"),
    ])).filter((m): m is string => m !== null);
    setFunding(errors.length ? errors.join(" · ") : null);
    await reload();
  }

  useEffect(() => {
    let live = true;
    setMd(null); setMdError(null);
    fetch(`/api/market-data?asset=${asset}`).then(async (r) => {
      const body = (await r.json()) as MarketData;
      if (!live) return;
      if (!r.ok) setMdError(friendlyError(body.error ?? "CoinGecko data unavailable")); else setMd(body);
    }).catch(() => { if (live) setMdError("CoinGecko data unavailable"); });
    return () => { live = false; };
  }, [asset]);

  // The price risk and cover sizing use: Pyth when fresh, else a labelled fallback (lib/mark.ts).
  const mark = useMemo(() => pickMark(asset, data?.pyth ?? null, Math.floor((data?.loadedAt ?? Date.now()) / 1000),
    position?.source === "jupiter" && position.venueMark ? { price: position.venueMark, at: position.loadedAt ?? Date.now() } : undefined,
    md?.lastPrice ? { price: md.lastPrice, at: md.to } : undefined), [asset, data, position, md]);

  return (
    <>
      <section className="space-y-2">
        <h1 className="text-3xl sm:text-4xl">Your {asset} perp, and cover for a crash</h1>
        <p className="max-w-2xl text-muted">Check how close you are to liquidation, then buy cover that pays if {asset} drops 5% within a day.</p>
        <div className="flex flex-wrap gap-2 pt-1" role="group" aria-label="Perp asset">
          {PERP_ASSETS.map((a) => (
            <button key={a} type="button" aria-pressed={a === asset} onClick={() => setAsset(a)}
              className={a === asset ? "btn" : "btn-ghost"}>{a}</button>
          ))}
        </div>
      </section>

      <Guide hasWallet={!!signer.publicKey} hasPosition={!!position}
        holdsCover={!!data?.markets.some((m) => !m.account.resolved && m.yes > 0)}
        holdsSettled={!!data?.markets.some((m) => m.account.resolved && (m.account.winningSide === 1 ? m.yes : m.no) > 0)} />

      {signer.publicKey && data && (
        <p className="text-sm text-muted">
          {signer.kind === "test" ? "Test wallet" : "Wallet"} <span className="num">{signer.publicKey.toBase58().slice(0, 6)}…</span> · {usd(data.usdc)} USDC · {data.sol.toFixed(3)} SOL
          {IS_DEVNET && signer.kind === "wallet" && (data.usdc === 0 || data.sol < 0.005) && (
            <> · <button className="font-semibold text-mint-dark underline" onClick={() => void fund()} disabled={funding === "Asking the faucets…"}>
              Get test {data.usdc === 0 ? "USDC" : "SOL"}{data.usdc === 0 && data.sol < 0.005 ? " and SOL" : ""}
            </button></>
          )}
        </p>
      )}
      {funding && <p className="text-sm text-amber-dark">{funding}</p>}
      {error && <p className="text-sm text-rose-dark">Could not load the markets. {error}</p>}
      {mdError && <p className="text-sm text-amber-dark">{mdError}</p>}

      <div id="wallet" />
      <div id="position" className="scroll-mt-6"><PositionPanel asset={asset} value={position} onChange={setPosition} defaultWallet={signer.kind === "wallet" ? signer.publicKey?.toBase58() : undefined} mark={mark?.price} /></div>
      {!position && <p className="text-sm text-muted">Steps 2 (your risk) and 3 (cover) open once you enter a position above.</p>}
      <div id="risk" className="scroll-mt-6">{position && mark && <RiskCard p={position} asset={asset} mark={mark} funding={md?.funding ?? null} fundingAt={md?.at} />}</div>
      {/* Step 3 appears once there's a position to cover. If you already hold shares, it shows anyway so you can cash out or claim. */}
      {data && (position || holds) ? (
        <div id="cover" className="scroll-mt-6"><Shield title={position ? "3. Cover a crash" : "Your cover"} asset={asset} markets={data.markets} pyth={data.pyth} price={mark?.price ?? null} position={position} history={md?.touch ?? null} historyAt={md?.at} liqline={signer.liqline} usdcBalance={data.usdc} onDone={() => void reload()} claimed={claimed} onClaimed={(k) => setClaimed((c) => (c.includes(k) ? c : [...c, k]))} /></div>
      ) : (
        !error && !data && <p className="text-sm text-faint">Loading markets…</p>
      )}
      {data && signer.liqline && <div id="vault" className="scroll-mt-6"><VaultPanel liqline={signer.liqline} markets={data.markets} walletUsdc={data.usdc} onDone={() => void reload()} /></div>}
    </>
  );
}
