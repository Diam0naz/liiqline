# Video descriptions

Ready to paste into YouTube, X or the submission form. Chapter times match the renders.

---

## Demo: "Liqline: 4.3% from zero" (1:37)

**Title:** Liqline: crash cover for perp traders, on Solana

A real SOL long on Jupiter Perps sits 4.3% from liquidation. Liqline shows how likely that fall is, from a year of CoinGecko prices, and sells one-day crash cover that pays 1 USDC a share if the price touches the line. Markets settle on-chain from signed Pyth prices: nobody picks the winner. The same works for BTC and ETH, through a cover vault with on-chain limits, and for AI agents paying over x402.

Chapters
0:00 A real trader, 4.3% from liquidation
0:12 How likely is that? A year of CoinGecko prices
0:22 Liqline sells cover
0:33 The value check: is the cover cheap?
0:40 Buying cover
0:47 Nobody picks the winner: a crash proven by Pyth
0:59 BTC and ETH perps, each with its own daily market
1:08 A cover vault and an assistant that says no
1:19 Agents pay over x402
1:30 Know your line. Cover the crash.

Live app (Solana devnet): https://liqline-rose.vercel.app
Code: https://github.com/Diam0naz/liiqline

Every screen is the live app. The trader's wallet address is shortened. Runs on devnet with test USDC. Data by CoinGecko API; live prices and settlement by Pyth. Narration is a generated voice.

---

## Technical: "One market's life" (2:38)

**Title:** Liqline under the hood: one crash market, from creation to settlement

One real Liqline market on Solana devnet, followed through its 12 transactions: created by the keeper on 4 Dec 2026 at 17:58 UTC with a strike 5% below the live Pyth price, priced from CoinGecko history, traded on the PREDICT pm-AMM, touched at 20:28 UTC, proven on-chain and settled YES. Along the way: the four checks in record_touch, what the program refuses, the keeper's CoinGecko cross-check before any NO settlement, the cover vault's agent_buy limits, and the paid x402 API with RPC failover.

Chapters
0:00 One market's life
0:10 create_market: a program address as the only authority
0:28 The line and the opening price
0:42 Trading on the pm-AMM, and the 2% fee
0:52 The watcher proves the crash
1:01 Four checks, on-chain
1:17 Everything else: refused
1:30 Settle: anyone can call resolve
1:44 A second opinion before NO
1:53 Cover bought by an assistant: agent_buy
2:09 Paid data over x402, and RPC failover
2:27 One market, every step checkable

Market: AoeEcirvBWbYZdtmksfXZyzqWJTL9zBkNzbFDJ2bHcgf (devnet)
Program: A6rdknGB7Xi6DyvtHJXkYttexem7JPturzeW5g82b8Dk (devnet)
Code and test records: https://github.com/Diam0naz/liiqline
Live app: https://liqline-rose.vercel.app

The code shown is condensed from programs/liqline/src/lib.rs and the keeper scripts in the repo. Data by CoinGecko API; prices and settlement by Pyth. Narration is a generated voice.
