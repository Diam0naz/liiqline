"use client";
import { useEffect, useState } from "react";
import { PositionPanel } from "@/components/PositionPanel";
import { RiskCard, type FundingData } from "@/components/RiskCard";
import { Shield, type TouchHistory } from "@/components/Shield";
import { usd } from "@/components/ShowMath";
import { useMarkets } from "@/lib/useMarkets";
import { useBurner, useSigner } from "@/lib/wallet";
import { Guide } from "@/components/Guide";
import { usePosition } from "@/lib/position";

interface MarketData { at: number; touch: Record<string, TouchHistory>; funding: FundingData; error?: string }

export default function Home() {
  const signer = useSigner();
  const { data, error, reload } = useMarkets(signer.publicKey);
  const burner = useBurner();
  useEffect(() => { if (burner.status === "ready") void reload(); }, [burner.status, reload]);
  const { position, setPosition } = usePosition();
  const holds = !!data?.markets.some((m) => m.yes > 0 || m.no > 0);
  const [md, setMd] = useState<MarketData | null>(null);
  const [mdError, setMdError] = useState<string | null>(null);

  useEffect(() => {
    fetch("/api/market-data").then(async (r) => {
      const body = (await r.json()) as MarketData;
      if (!r.ok) setMdError(body.error ?? "CoinGecko data unavailable"); else setMd(body);
    }).catch(() => setMdError("CoinGecko data unavailable"));
  }, []);

  return (
    <>
      <section className="space-y-2">
        <h1 className="text-3xl sm:text-4xl">Your SOL perp, and cover for a crash</h1>
        <p className="max-w-2xl text-muted">Check how close you are to liquidation, then buy cover that pays if SOL drops 5% within a day.</p>
      </section>

      <Guide hasWallet={!!signer.publicKey} hasPosition={!!position}
        holdsCover={!!data?.markets.some((m) => !m.account.resolved && m.yes > 0)}
        holdsSettled={!!data?.markets.some((m) => m.account.resolved && (m.account.winningSide === 1 ? m.yes : m.no) > 0)} />

      {signer.publicKey && data && (
        <p className="text-sm text-muted">
          {signer.kind === "test" ? "Test wallet" : "Wallet"} <span className="num">{signer.publicKey.toBase58().slice(0, 6)}…</span> · {usd(data.usdc)} USDC · {data.sol.toFixed(3)} SOL
        </p>
      )}
      {error && <p className="text-sm text-rose-dark">Could not read the chain: {error}</p>}
      {mdError && <p className="text-sm text-amber-dark">{mdError}</p>}

      <div id="wallet" />
      <div id="position" className="scroll-mt-6"><PositionPanel value={position} onChange={setPosition} defaultWallet={signer.kind === "wallet" ? signer.publicKey?.toBase58() : undefined} mark={data?.pyth.price} /></div>
      {!position && <p className="text-sm text-muted">Steps 2 (your risk) and 3 (cover) open once you enter a position above.</p>}
      <div id="risk" className="scroll-mt-6">{position && data && <RiskCard p={position} pyth={data.pyth} funding={md?.funding ?? null} fundingAt={md?.at} />}</div>
      {/* Step 3 appears once there's a position to cover. If you already hold shares, it shows anyway so you can cash out or claim. */}
      {data && (position || holds) ? (
        <div id="cover" className="scroll-mt-6"><Shield title={position ? "3. Cover a crash" : "Your cover"} markets={data.markets} pyth={data.pyth} position={position} history={md?.touch ?? null} historyAt={md?.at} liqline={signer.liqline} usdcBalance={data.usdc} onDone={() => void reload()} /></div>
      ) : (
        !error && !data && <p className="text-sm text-faint">Loading markets…</p>
      )}
    </>
  );
}
