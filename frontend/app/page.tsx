"use client";
import { useEffect, useState } from "react";
import { PositionPanel, type PositionInput } from "@/components/PositionPanel";
import { RiskCard, type FundingData } from "@/components/RiskCard";
import { Shield, type TouchHistory } from "@/components/Shield";
import { usd } from "@/components/ShowMath";
import { useMarkets } from "@/lib/useMarkets";
import { useBurner, useSigner } from "@/lib/wallet";
import { IS_DEVNET } from "@/lib/config";

interface MarketData { at: number; touch: Record<string, TouchHistory>; funding: FundingData; error?: string }

export default function Home() {
  const signer = useSigner();
  const { data, error, reload } = useMarkets(signer.publicKey);
  const burner = useBurner();
  useEffect(() => { if (burner.status === "ready") void reload(); }, [burner.status, reload]);
  const [position, setPosition] = useState<PositionInput | null>(null);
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
      <section className="space-y-5 pt-6 pb-4">
        <span className="tag bg-sun">Live on Solana {IS_DEVNET ? "devnet" : "mainnet"}</span>
        <h1 className="max-w-4xl text-4xl leading-[1.05] sm:text-6xl">
          How close is your SOL perp to{" "}
          <span className="inline-block -rotate-1 rounded-lg border-2 border-ink bg-mint px-2 shadow-[4px_4px_0_0_#000]">liquidation</span>?
        </h1>
        <p className="max-w-2xl text-lg text-muted">Check your risk, then buy cover that pays if SOL drops 5% within 24 hours. Settled from signed Pyth prices by our open Solana program.</p>
      </section>

      {signer.publicKey && data && (
        <p className="text-sm text-muted">
          {signer.kind === "test" ? "Test wallet" : "Wallet"} <span className="num">{signer.publicKey.toBase58().slice(0, 6)}…</span> · {usd(data.usdc)} USDC · {data.sol.toFixed(3)} SOL
        </p>
      )}
      {error && <p className="text-sm text-rose-dark">Could not read the chain: {error}</p>}
      {mdError && <p className="text-sm text-amber-dark">{mdError}</p>}

      <PositionPanel value={position} onChange={setPosition} defaultWallet={signer.kind === "wallet" ? signer.publicKey?.toBase58() : undefined} />
      {position && data && <RiskCard p={position} pyth={data.pyth} funding={md?.funding ?? null} fundingAt={md?.at} />}
      {data ? (
        <Shield markets={data.markets} pyth={data.pyth} position={position} history={md?.touch ?? null} historyAt={md?.at} liqline={signer.liqline} usdcBalance={data.usdc} onDone={() => void reload()} />
      ) : (
        !error && <p className="text-sm text-faint">Loading markets…</p>
      )}
    </>
  );
}
