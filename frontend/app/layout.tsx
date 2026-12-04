import type { Metadata } from "next";
import type { ReactNode } from "react";
import { Plus_Jakarta_Sans, Syne } from "next/font/google";
import "./globals.css";
import { Providers } from "@/lib/wallet";
import { Header } from "@/components/Header";

const syne = Syne({ subsets: ["latin"], weight: ["700", "800"], variable: "--font-syne" });
const jakarta = Plus_Jakarta_Sans({ subsets: ["latin"], variable: "--font-jakarta" });

export const metadata: Metadata = {
  title: "Liqline: crash cover for SOL perp traders",
  description: "See how close your SOL perp is to liquidation, then cover a crash with a 24-hour pm-AMM market settled from Pyth prices.",
};

export default function RootLayout({ children }: { children: ReactNode }) {
  return (
    <html lang="en" className={`${syne.variable} ${jakarta.variable}`}>
      <body>
        <Providers>
          <Header />
          <main className="mx-auto max-w-5xl space-y-6 px-4 pb-16">{children}</main>
          <footer className="border-t-2 border-ink bg-white px-4 py-6 text-xs text-muted"><div className="mx-auto max-w-5xl">
            Prices: Pyth (settlement), CoinGecko (history and funding, Data by CoinGecko), Jupiter Perps (positions).
            Markets run on the PREDICT pm-AMM. Devnet uses test money with no value.
          </div></footer>
        </Providers>
      </body>
    </html>
  );
}
