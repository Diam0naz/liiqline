"use client";
/** Crash markets beyond SOL: BTC, ETH and tokenized stocks, each on its own Pyth feed. */
import Link from "next/link";
import { useEffect } from "react";
import { OtherMarkets } from "@/components/OtherMarkets";
import { useMarkets } from "@/lib/useMarkets";
import { useBurner, useSigner } from "@/lib/wallet";

export default function Markets() {
  const signer = useSigner();
  const { data, error, reload } = useMarkets(signer.publicKey, "other");
  const burner = useBurner();
  useEffect(() => { if (burner.status === "ready") void reload(); }, [burner.status, reload]);
  return (
    <>
      <section className="space-y-2 pt-2">
        <h1 className="text-3xl font-bold">Markets beyond SOL</h1>
        <p className="text-muted">
          Crash markets on other assets: BTC, ETH and tokenized stocks on Solana. For SOL perp cover sized to your position, use the <Link href="/app">app page</Link>;
          to see how often any asset has crashed, use the crash odds on the <Link href="/checkup">checkup page</Link>.
        </p>
      </section>
      {error && <p className="text-sm text-rose-dark" role="alert">{error}</p>}
      {!data && !error && <p className="text-sm text-faint">Loading markets…</p>}
      {data && <OtherMarkets markets={data.markets} feeds={data.feeds} liqline={signer.liqline} usdcBalance={data.usdc} onDone={() => void reload()} />}
    </>
  );
}
