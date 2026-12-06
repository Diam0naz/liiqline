import Link from "next/link";
import { IS_DEVNET } from "@/lib/config";
import { LiveNumbers } from "@/components/LiveNumbers";

const STEPS = [
  { n: "1", color: "bg-mint", title: "Check your risk", text: "Load your SOL perp from Jupiter Perps, or type it in. See your liquidation price and what a crash would do to it." },
  { n: "2", color: "bg-sun", title: "Buy cover", text: "Buy YES shares in a one-day market: “Will SOL touch 5% below today’s price?” Each share pays 1 USDC if it does." },
  { n: "3", color: "bg-rose", title: "A crash gets proven", text: "If SOL touches the line, anyone can prove it with a signed Pyth price. Our bot checks too, but it doesn’t have to be us." },
  { n: "4", color: "bg-sky", title: "Claim or cash out", text: "After the day ends, the market settles and winners claim. Changed your mind? Sell your shares back to the pool at any time." },
];

const TRUST = [
  { title: "Settled by code, not by us", text: "Our Solana program reads the Pyth price itself. We can’t pick the winner." },
  { title: "Anyone can settle", text: "Proving a crash and settling a market are open to everyone, so the market works even if our bot stops." },
  { title: "Every step is public", text: "The Proof page links every market and test transaction so you can check them yourself." },
  { title: "We say what we don’t do", text: "Our limits are written down too, like the gaps in our hourly bot." },
];

const FAQ = [
  { q: "Is this insurance?", a: "No. You buy shares in a prediction market. They pay 1 USDC each if SOL touches the line before the market ends, and nothing if it doesn’t." },
  { q: "Is this real money?", a: IS_DEVNET ? "Not yet. The app runs on Solana devnet with test USDC that has no value. You can try everything for free." : "Yes. Markets use real USDC on Solana mainnet." },
  { q: "What if SOL drops and bounces back quickly?", a: "Cover pays if SOL touches the line at any moment, even if it recovers. But someone has to prove it with a Pyth price from that moment. Our bot checks every hour, so a very quick drop could be missed, and the market would settle NO." },
  { q: "Do I need a wallet?", a: IS_DEVNET ? "No. Press “Try with a test wallet” in the app and we fund a fresh wallet with test money." : "Yes, a Solana wallet such as Phantom or Solflare." },
  { q: "Who sets the price of cover?", a: "The PREDICT pm-AMM pool. It opens at how often a 5% drop happened over the last year (Data by CoinGecko API), then moves as people buy and sell." },
];

export default function Landing() {
  return (
    <div className="space-y-24 pb-8">
      {/* Hero */}
      <section className="space-y-6 pt-6">
        <span className="tag bg-sun">Live on Solana {IS_DEVNET ? "devnet" : "mainnet"}</span>
        <h1 className="max-w-4xl text-5xl leading-[1.02] sm:text-7xl">
          Don’t let one bad hour{" "}
          <span className="inline-block -rotate-1 rounded-lg border-2 border-ink bg-mint px-2 shadow-[5px_5px_0_0_#000]">liquidate</span>{" "}
          your SOL trade.
        </h1>
        <p className="max-w-2xl text-lg text-muted">
          Liqline shows how close your SOL perp is to liquidation. Then it sells one-day crash cover that pays if SOL drops 5%,
          settled on-chain from signed Pyth prices.
        </p>
        <div className="flex flex-wrap gap-3">
          <Link href="/app" className="btn px-6 py-3 text-base no-underline">Open the app</Link>
          <Link href="/proof" className="btn-ghost px-5 py-2.5 text-base no-underline">See the proof</Link>
        </div>
      </section>

      {/* Live numbers */}
      <LiveNumbers />

      {/* How it works */}
      <section className="space-y-6" id="how">
        <h2 className="text-4xl sm:text-5xl">How it works</h2>
        <ol className="grid gap-5 sm:grid-cols-2 lg:grid-cols-4">
          {STEPS.map((s) => (
            <li key={s.n} className="card space-y-3">
              <span className={`inline-flex size-10 items-center justify-center rounded-md border-2 border-ink font-display text-xl font-extrabold ${s.color}`}>{s.n}</span>
              <h3 className="text-xl">{s.title}</h3>
              <p className="text-sm text-muted">{s.text}</p>
            </li>
          ))}
        </ol>
      </section>

      {/* Trust */}
      <section className="space-y-6">
        <h2 className="text-4xl sm:text-5xl">
          Why you can{" "}
          <span className="inline-block rotate-1 rounded-lg border-2 border-ink bg-sky px-2 shadow-[4px_4px_0_0_#000]">trust</span>{" "}
          the result
        </h2>
        <div className="grid gap-5 sm:grid-cols-2">
          {TRUST.map((t) => (
            <div key={t.title} className="card">
              <h3 className="text-xl">{t.title}</h3>
              <p className="mt-2 text-sm text-muted">{t.text}</p>
            </div>
          ))}
        </div>
      </section>

      {/* Built on */}
      <section className="space-y-4">
        <h2 className="text-3xl">Built on</h2>
        <div className="flex flex-wrap gap-3">
          {[["PREDICT pm-AMM", "the market and its pool"], ["Pyth", "the price that settles it"], ["CoinGecko", "a year of price history"], ["Jupiter Perps", "your position"], ["Solana", "where it all runs"]].map(([name, role]) => (
            <span key={name} className="rounded-lg border-2 border-ink bg-white px-3 py-2 text-sm shadow-[3px_3px_0_0_#000]">
              <b>{name}</b> <span className="text-muted">· {role}</span>
            </span>
          ))}
        </div>
      </section>

      {/* FAQ */}
      <section className="space-y-6">
        <h2 className="text-4xl sm:text-5xl">Questions</h2>
        <div className="space-y-3">
          {FAQ.map((f) => (
            <details key={f.q} className="card group">
              <summary className="cursor-pointer list-none font-display text-lg font-bold">
                <span className="mr-2 inline-block transition-transform group-open:rotate-45">+</span>{f.q}
              </summary>
              <p className="mt-3 text-sm text-muted">{f.a}</p>
            </details>
          ))}
        </div>
      </section>

      {/* Final call */}
      <section className="rounded-xl border-2 border-ink bg-mint p-8 text-center shadow-[8px_8px_0_0_#000] sm:p-12">
        <h2 className="text-4xl sm:text-5xl">See your liquidation risk in a minute.</h2>
        <p className="mx-auto mt-3 max-w-xl text-ink/80">{IS_DEVNET ? "Free to try with test money. No wallet needed." : "Connect a wallet or type in your position."}</p>
        <Link href="/app" className="btn mt-6 inline-block bg-white px-6 py-3 text-base no-underline">Open the app</Link>
      </section>
    </div>
  );
}
