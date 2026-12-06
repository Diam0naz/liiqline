"use client";
import { friendlyError } from "@/lib/errors";
import { useEffect, useState } from "react";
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

interface MarketData { at: number; touch: Record<string, TouchHistory>; funding: FundingData; error?: string }

export default function Home() {
  const signer = useSigner();
  const { data, error, reload } = useMarkets(signer.publicKey);
  const burner = useBurner();
  useEffect(() => { if (burner.status === "ready") void reload(); }, [burner.status, reload]);
  const { position, setPosition } = usePosition();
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
    fetch("/api/market-data").then(async (r) => {
      const body = (await r.json()) as MarketData;
      if (!r.ok) setMdError(friendlyError(body.error ?? "CoinGecko data unavailable")); else setMd(body);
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
      <div id="position" className="scroll-mt-6"><PositionPanel value={position} onChange={setPosition} defaultWallet={signer.kind === "wallet" ? signer.publicKey?.toBase58() : undefined} mark={data?.pyth.price} /></div>
      {!position && <p className="text-sm text-muted">Steps 2 (your risk) and 3 (cover) open once you enter a position above.</p>}
      <div id="risk" className="scroll-mt-6">{position && data && <RiskCard p={position} pyth={data.pyth} funding={md?.funding ?? null} fundingAt={md?.at} />}</div>
      {/* Step 3 appears once there's a position to cover. If you already hold shares, it shows anyway so you can cash out or claim. */}
      {data && (position || holds) ? (
        <div id="cover" className="scroll-mt-6"><Shield title={position ? "3. Cover a crash" : "Your cover"} markets={data.markets} pyth={data.pyth} position={position} history={md?.touch ?? null} historyAt={md?.at} liqline={signer.liqline} usdcBalance={data.usdc} onDone={() => void reload()} claimed={claimed} onClaimed={(k) => setClaimed((c) => (c.includes(k) ? c : [...c, k]))} /></div>
      ) : (
        !error && !data && <p className="text-sm text-faint">Loading markets…</p>
      )}
      {data && signer.liqline && <div id="vault" className="scroll-mt-6"><VaultPanel liqline={signer.liqline} markets={data.markets} walletUsdc={data.usdc} onDone={() => void reload()} /></div>}
    </>
  );
}
