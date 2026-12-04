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
    <header className="mx-auto flex max-w-5xl flex-wrap items-center justify-between gap-3 px-4 py-5">
      <div className="flex items-baseline gap-4">
        <Link href="/" className="text-xl font-bold text-zinc-100 hover:no-underline">Liqline</Link>
        <Link href="/proof" className="text-sm">Proof &amp; stats</Link>
        <span className="rounded bg-zinc-800 px-2 py-0.5 text-xs text-zinc-300">{CLUSTER}</span>
      </div>
      <div className="flex flex-wrap items-center gap-2">
        {IS_DEVNET && !connected && (
          burner.status === "ready" && burner.keypair ? (
            <span className="text-xs text-zinc-400">Test wallet {burner.keypair.publicKey.toBase58().slice(0, 4)}…</span>
          ) : (
            <button className="btn-ghost" onClick={burner.start} disabled={burner.status === "funding"}>
              {burner.status === "funding" ? "Funding test wallet…" : "Try with a test wallet"}
            </button>
          )
        )}
        <WalletMultiButton />
      </div>
      {burner.message && <p className="w-full text-xs text-amber-300">{burner.message}</p>}
    </header>
  );
}
