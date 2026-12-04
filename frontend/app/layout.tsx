import type { Metadata } from "next";
import type { ReactNode } from "react";
import "./globals.css";
import { Providers } from "@/lib/wallet";
import { Header } from "@/components/Header";

export const metadata: Metadata = {
  title: "Liqline: crash cover for SOL perp traders",
  description: "See how close your SOL perp is to liquidation, then cover a crash with a 24-hour pm-AMM market settled from Pyth prices.",
};

export default function RootLayout({ children }: { children: ReactNode }) {
  return (
    <html lang="en">
      <body>
        <Providers>
          <Header />
          <main className="mx-auto max-w-5xl space-y-6 px-4 pb-16">{children}</main>
          <footer className="mx-auto max-w-5xl px-4 pb-10 text-xs text-zinc-500">
            Prices: Pyth (settlement), CoinGecko (history and funding, Data by CoinGecko), Jupiter Perps (positions).
            Markets run on the PREDICT pm-AMM. Devnet uses test money with no value.
          </footer>
        </Providers>
      </body>
    </html>
  );
}
