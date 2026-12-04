"use client";
import Link from "next/link";
import { WalletMultiButton } from "@solana/wallet-adapter-react-ui";
import { useWallet } from "@solana/wallet-adapter-react";
import { CLUSTER, IS_DEVNET } from "@/lib/config";
import { useBurner } from "@/lib/wallet";

export function Header() {
  const burner = useBurner();
  const { connected } = useWallet();
  return (
    <div className="mb-6 border-b-2 border-ink bg-cream"><header className="mx-auto flex max-w-5xl flex-wrap items-center justify-between gap-3 px-4 py-4">
      <div className="flex items-baseline gap-4">
        <Link href="/" className="font-display text-2xl font-extrabold text-ink no-underline">Liq<span className="text-mint-dark">line</span></Link>
        <Link href="/proof" className="text-sm">Proof &amp; stats</Link>
        <span className="tag bg-sky">{CLUSTER}</span>
      </div>
      <div className="flex flex-wrap items-center gap-2">
        {IS_DEVNET && !connected && (
          burner.status === "ready" && burner.keypair ? (
            <span className="text-xs text-muted">Test wallet {burner.keypair.publicKey.toBase58().slice(0, 4)}…</span>
          ) : (
            <button className="btn-ghost" onClick={burner.start} disabled={burner.status === "funding"}>
              {burner.status === "funding" ? "Funding test wallet…" : "Try with a test wallet"}
            </button>
          )
        )}
        <WalletMultiButton />
      </div>
      {burner.message && <p className="w-full text-xs text-amber-dark">{burner.message}</p>}
    </header></div>
  );
}
