"use client";
import Link from "next/link";
import { usePathname } from "next/navigation";
import { WalletMultiButton } from "@solana/wallet-adapter-react-ui";
import { useWallet } from "@solana/wallet-adapter-react";
import { CLUSTER, IS_DEVNET } from "@/lib/config";
import { useBurner, useSigner } from "@/lib/wallet";
import { KEEPER_ADDRESS } from "@/lib/config";

const NAV = [
  { href: "/app", label: "App" },
  { href: "/checkup", label: "Checkup" },
  { href: "/markets", label: "Markets" },
  { href: "/monitor", label: "Monitor" },
  { href: "/analytics", label: "Analytics" },
  { href: "/proof", label: "Proof" },
];

export function Header() {
  const burner = useBurner();
  const { connected } = useWallet();
  const path = usePathname();
  const { publicKey } = useSigner();
  // The market-opening page is linked only for the admin wallet; anyone can still open /admin to read why.
  const nav = publicKey?.toBase58() === KEEPER_ADDRESS ? [...NAV, { href: "/admin", label: "Open a market" }] : NAV;
  // The landing and privacy pages get one clear button instead of wallet controls.
  const outside = path === "/" || path === "/privacy";
  return (
    <div className="mb-6 border-b-2 border-ink bg-cream">
      <header className="mx-auto flex max-w-5xl flex-wrap items-center justify-between gap-3 px-4 py-4">
        <div className="flex flex-wrap items-center gap-4">
          <Link href="/" className="font-display text-2xl font-extrabold text-ink no-underline">Liq<span className="text-mint-dark">line</span></Link>
          <nav className="flex gap-1" aria-label="Pages">
            {nav.map((n) => (
              <Link key={n.href} href={n.href} aria-current={path === n.href ? "page" : undefined}
                className={`rounded-md border-2 px-2.5 py-1 text-sm font-semibold no-underline ${path === n.href ? "border-ink bg-white text-ink shadow-[2px_2px_0_0_#000]" : "border-transparent text-muted hover:text-ink"}`}>
                {n.label}
              </Link>
            ))}
          </nav>
          <span className="tag bg-sky">{CLUSTER}</span>
        </div>
        {outside ? (
          <Link href="/app" className="btn no-underline">Open the app</Link>
        ) : (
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
        )}
      </header>
      {burner.message && !outside && <p className="mx-auto max-w-5xl px-4 pb-3 text-xs text-amber-dark">{burner.message}</p>}
    </div>
  );
}
