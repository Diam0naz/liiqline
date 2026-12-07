"use client";
import { useEffect, useState } from "react";
import { IS_DEVNET } from "@/lib/config";

export const GUIDE_KEY = "liqline-guide-hidden";

/**
 * The step-by-step guide at the top of the app. It shows where you are and what to do next,
 * worked out from what you have done so far. You can hide it; it stays hidden in this browser.
 */
export function Guide({ hasWallet, hasPosition, holdsCover, holdsSettled }: { hasWallet: boolean; hasPosition: boolean; holdsCover: boolean; holdsSettled: boolean }) {
  const [hidden, setHidden] = useState(false);
  useEffect(() => setHidden(localStorage.getItem(GUIDE_KEY) === "1"), []);
  const toggle = () => {
    localStorage.setItem(GUIDE_KEY, hidden ? "0" : "1");
    setHidden(!hidden);
  };

  const steps = [
    { id: "wallet", title: "Get a wallet", done: hasWallet,
      hint: IS_DEVNET ? "Press “Try with a test wallet” at the top. It’s free: we fill a new wallet with test money." : "Connect Phantom or Solflare at the top right." },
    { id: "position", title: "Enter your position", done: hasPosition,
      hint: "Pick SOL, BTC or ETH, then load your perp from Jupiter Perps with your wallet address, or type in its size, entry price and collateral." },
    { id: "risk", title: "Read your risk", done: hasPosition && (holdsCover || holdsSettled),
      hint: "Check your liquidation price and how far the price is from it. Drag the shock slider to see what a crash would do." },
    { id: "cover", title: "Buy cover", done: holdsCover || holdsSettled,
      hint: "Pick how many YES shares to buy. Each pays 1 USDC if the price touches the line before the market ends. We suggest an amount from your position." },
    { id: "cover", title: "Wait, cash out or claim", done: false,
      hint: holdsSettled ? "Your market has settled. Press Claim to collect what you won." : "Hold until the market ends, or press Cash out to sell your shares back. If the price touches the line, press “Prove the crash”." },
  ];
  const current = steps.findIndex((s) => !s.done);
  const now = steps[current] ?? steps[steps.length - 1]!;

  if (hidden) {
    return <button className="text-xs text-faint underline" onClick={toggle}>Show the step-by-step guide</button>;
  }
  return (
    <section className="card space-y-4 bg-sun/30" aria-label="How to use this page">
      <div className="flex items-start justify-between gap-3">
        <h2 className="text-xl">How to use Liqline</h2>
        <button className="text-xs text-muted underline" onClick={toggle}>Hide</button>
      </div>
      <ol className="grid gap-2 sm:grid-cols-5">
        {steps.map((s, i) => (
          <li key={i}>
            <a href={`#${s.id}`}
              className={`flex h-full items-center gap-2 rounded-lg border-2 px-2 py-2 text-sm font-semibold no-underline ${
                i === current ? "border-ink bg-white text-ink shadow-[3px_3px_0_0_#000]" : s.done ? "border-ink/30 bg-mint/30 text-ink" : "border-ink/20 text-muted"}`}>
              <span className={`inline-flex size-6 shrink-0 items-center justify-center rounded border-2 border-ink text-xs ${s.done ? "bg-mint" : i === current ? "bg-sun" : "bg-white"}`}>
                {s.done ? "✓" : i + 1}
              </span>
              {s.title}
            </a>
          </li>
        ))}
      </ol>
      <p className="text-sm"><b>Next:</b> {now.hint}</p>
      <p className="text-xs text-muted">Stuck? Ask the assistant: the button at the bottom right of the screen.</p>
    </section>
  );
}
