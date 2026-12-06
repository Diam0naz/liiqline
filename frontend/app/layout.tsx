import type { Metadata } from "next";
import type { ReactNode } from "react";
import { Plus_Jakarta_Sans, Syne } from "next/font/google";
import "./globals.css";
import { Providers } from "@/lib/wallet";
import { Header } from "@/components/Header";
import { CookieNotice } from "@/components/CookieNotice";
import { Assistant } from "@/components/Assistant";
import { PositionProvider } from "@/lib/position";
import Link from "next/link";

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
          <PositionProvider>
          <Header />
          <main className="mx-auto max-w-5xl space-y-6 px-4 pb-16">{children}</main>
          <footer className="border-t-2 border-ink bg-white px-4 py-6 text-xs text-muted"><div className="mx-auto max-w-5xl">
            Prices: Pyth (settlement), CoinGecko (history and funding, Data by CoinGecko API), Jupiter Perps (positions).
            Markets run on the PREDICT pm-AMM. Devnet uses test money with no value.
            <span className="mt-2 flex gap-4">
              <Link href="/privacy">Privacy</Link>
              <a href="https://github.com/Diam0naz/liiqline" target="_blank" rel="noreferrer">Source code</a>
            </span>
          </div></footer>
          <CookieNotice />
          <Assistant />
          </PositionProvider>
        </Providers>
      </body>
    </html>
  );
}
