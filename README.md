# Liqline

**Crash cover for SOL perp traders, on Solana.**

Liqline shows how close your SOL perp position is to liquidation. Then it sells one-day crash cover: YES shares in a market that asks "Will SOL touch 5% below today's price before tomorrow?" Each share pays 1 USDC if it does. Our Solana program settles every market from signed Pyth prices, so nobody, including us, picks the winner.

Status: **working on Solana devnet** with test money. Not on mainnet yet.

## What works today

| Part | What it does | Where |
|---|---|---|
| Landing page | Explains Liqline, with live numbers from the chain and CoinGecko | `/` |
| App | Load a position from Jupiter Perps or type it in, see your liquidation risk, buy cover, cash out, prove a crash, settle, claim | `/app` |
| Position checkup | Paste any wallet address, no connection needed. For each SOL, BTC and ETH perp position on Jupiter Perps it says how far the price can fall before liquidation, how often that asset fell that far within a day over the last year, and what cover in an open market on the same asset would cost and pay, with a value check. Cover for each asset is bought on the app page, which has a SOL / BTC / ETH selector. | `/checkup` |
| Crash odds for crypto and stocks | Pick SOL, BTC, ETH or any of the 25 tokenized stocks CoinGecko lists (NVDAx, TSLAx, SPYx and more), a fall and a window. It shows how often that fall happened over the last year, with a 95% range and the caveats (hourly data, stock market hours). The assistant answers these questions too. | `/checkup`, `/api/odds` |
| Value check | On every open market: the YES price next to how often SOL fell as far as the strike is below the live price, in the same number of hours, over the last year (CoinGecko hourly prices, with a 95% range). It says whether cover looks cheap, fair or expensive next to that history, and shows the math. | market cards, `/api/value` |
| Markets beyond SOL | Crash markets on BTC, ETH and tokenized stocks, each settled on its own Pyth feed, fixed when the market opens. Each card says whether Pyth's on-chain price for the asset is updating, gives a value check against that asset's own CoinGecko history, and explains how it settles. Buying is off while the price is stale, because no crash could be proven. A table shows which assets are live right now. The keeper opens markets for the assets in `MARKET_ASSETS`, only while their price is updating. | `/markets` |
| Paid API for agents (x402) | Agents pay per call in USDC on Solana with [x402](https://x402.org): crash odds for any asset ($0.01), every open market with its value check ($0.01), a position checkup for any wallet ($0.02), and a cover trade ($0.03): for a wallet's SOL, BTC or ETH long, an unsigned devnet transaction that buys the cover sized to it, which the agent signs and sends itself. An unpaid call gets 402 with the price, an x402 client pays and retries, and the facilitator pays the network fee, so the agent needs no SOL. Payment settles only when the answer is a success. Each endpoint is declared for Bazaar discovery. The free index at `/api/paid` lists them. The cover trade was tested end to end against the live site: `scripts/cover-api-test.ts`, record in `docs/cover-api-test.json`. | `/api/paid` |
| Cover vault | Set aside a budget the assistant can use to buy cover for you, with any wallet. You choose the most per buy, the most per day, the highest price per share and an end date, and deposit USDC, all in one signature. Our program checks every limit on-chain. The shares stay in the vault, and only you can withdraw: everything at any time, or the shares to your wallet. You can also switch the assistant off at once. Winnings are claimed straight into the vault. | `/app#vault` |
| Step-by-step guide | Shows where you are and what to do next. Steps 2 (risk) and 3 (cover) open once you enter a position. | top of `/app` |
| Assistant | A chat panel on every page. It moves you around the app, reads your position and wallet, runs a checkup on any wallet address, explains your risk and suggests a cover size. It reads the value check before it quotes or buys cover, says whether the price looks cheap or expensive next to history, and names its sources (Pyth, CoinGecko, Jupiter Perps, the market account). Anything that sends a transaction is a button you press and sign. With a test wallet you can switch on "Let the assistant trade": it then buys, cashes out, proves, settles and claims by itself, within a per-buy and per-day USDC limit you set. It holds back from cover that looks expensive and says why, unless you tell it to go ahead. With any wallet that has a cover vault, you sign one permission (a memo that is never sent, valid for 24 hours) and the assistant can buy cover from the vault with its own key, one buy per message, with a receipt. It won't buy cover the value check calls expensive unless you say to go ahead. | bottom right |
| Monitor | Live dashboard: Pyth vs CoinGecko price, every market, keeper and sponsor wallets, alerts | `/monitor` |
| Analytics | Usage over time from public transactions: trades, wallets, volume, fees, how markets ended, opening odds vs results. No visitor tracking. | `/analytics` |
| Proof | Every market, trade and test transaction, with links to check on-chain | `/proof` |
| Open a market | For the admin wallet only: pick the drop (5% or 10%), the length and the pool seed, check the live strike and starting odds, then open it. Anyone else sees why they can't. | `/admin` |
| Test wallets | One click gives a new wallet 1,000 test USDC (PREDICT faucet) and 0.01 SOL for fees (our sponsor). A connected wallet with no test USDC or SOL gets a "Get test USDC" link. | header, `/app` |
| Solana program | Creates markets, records a crash from a Pyth price, settles, pays fees to the admin | `programs/liqline` |
| Keeper bot | Opens a market each day, watches Pyth for a crash, settles and collects | `scripts/keeper` |
| Plain errors | Every error is one plain sentence: which rule refused a transaction, a cancelled signature, a missing fee, a slow network. The raw error goes to the browser console. | everywhere |
| Privacy | Cookie notice, and a privacy page in plain words | `/privacy`, [docs/PRIVACY.md](docs/PRIVACY.md) |

### Checked on devnet

- **Paid API for agents** (7 Dec 2026). `scripts/x402-test.ts` ran 7 checks against the live site (devnet, x402.org facilitator), and all passed. A new agent wallet held 0.05 test USDC and no SOL. An unpaid call got 402 with the price. Paid calls for NVDAx crash odds, the open markets and a wallet checkup each charged exactly $0.01, $0.01 and $0.02, settled on-chain to the payee. A bad request got 400 and cost nothing, and the agent never needed SOL. Record: `docs/x402-test.json`.
- **Markets on other Pyth feeds** (6 Dec 2026). The program now stores each market's Pyth feed in a record made with the market. `scripts/feed.ts` opened three 6-minute markets, on BTC, on the NVDAx token feed and on SOL, and ran 9 checks, all passed. The program refused a feed market on SOL/USD, a SOL price for the BTC market, a BTC price for the SOL market, another market's feed record, and a stale NVDAx price. The keeper's watcher proved the BTC and SOL crashes on its own from live Pyth prices, and both settled YES. The NVDAx market's strike had been set from a 69-day-old devnet price, so the keeper's resolver saw CoinGecko's live price already below the line and refused to settle it NO. That is the safety check working. It then settled NO by a direct call. The test script had lost its network connection by then, so that last check was finished by hand; the record (`docs/feed-test.json`) says so.
- **Cover vault** (6 Dec 2026). The program now has a vault that lets an assistant buy cover for its owner without being able to take the owner's money. `scripts/vault.ts` ran 10 checks on devnet, and all passed. The owner opened a vault in one signature, with rules of 0.5 USDC a buy, 0.8 a day, at most 50% a share, for 1 hour, and deposited 1.5 USDC. The assistant's key bought 0.3 and then 0.4 USDC of YES; the shares stayed in the vault and the assistant held nothing. The chain refused a buy over the per-buy limit, one over the daily limit, one over the price limit, a stranger's buy, the assistant trying to withdraw, the assistant redirecting the pool's fee to itself, and any buy after the owner pressed stop. The owner then withdrew all 0.8 USDC and 2.96 YES. The record is in `docs/vault-test.json`. A second test (`scripts/vault-claim.ts`, `docs/vault-claim-test.json`) covered winnings: the assistant bought 2.26 YES through a vault in a 6-minute market, the crash was proven, the market settled YES, the assistant's key claimed 2.26 USDC into the vault, and the owner withdrew it. Before this we checked a plain SPL approval (`scripts/delegate.ts`, `docs/delegate-test.json`): the pool refuses it, because the USDC must belong to whoever signs the trade.
- **Checkup across SOL, BTC and ETH** (7 Dec 2026). In a real browser, one live mainnet wallet holding a BTC, a SOL and an ETH long got three cards. The BTC long (0.00733 BTC at 28.9x, liquidation $45,914.76) was matched to the open BTC market: 11.5 YES shares for about $3.21, flagged as paying only after liquidation because the market's line sits below it, with the value check calling the price fair. The SOL long was matched to the SOL market as before. The ETH long got its odds (ETH fell 4.0% within a day 14.2% of the time last year) and a plain note that there is no ETH market yet. Jupiter's BTC and ETH records use 8 decimals; the parser checks that size, token amount and entry price agree.
- **Position checkup and value check** (6 Dec 2026). In a real browser, the checkup loaded a live mainnet SOL long (4.30 SOL at 1.1x, liquidation $23.76) and said SOL never fell 59.8% within a day last year. It offered 21.25 YES shares for about $14.64 in the open market, and the value check called that cover expensive: the market charged 16.6% for a touch, while SOL fell 8.4% within 18 hours only 1.2% of the time last year (likely 0.6–2.7%). The market card, the assistant and the checkup gave the same verdict. A bad address gets a plain sentence.
- **Trading stops after a crash** (5 Dec 2026). The daily market was touched and its YES still sold at 0.5%: 1 USDC bought 12.43 YES, each certain to pay 1 USDC. The keeper's watcher pulled its liquidity, and the same buy is now refused ("insufficient liquidity").
- **Claim after settle, both outcomes** (4 Dec 2026). In a real browser, a new test wallet bought YES in two 6-minute test markets: one with the strike above the live price (YES wins), one far below (NO wins). The keeper's watcher proved the crash on its own, 28 seconds after the market opened. The wallet settled both markets and claimed $2.00 from the YES market (USDC went from $999.48 to $1,001.48). The NO market showed "nothing to claim" and no Claim button.
- **Cash out from a pool pushed to 100%** (4 Dec 2026). A 49.49-share buy pushed a 10 USDC pool's YES price to 100%. Our local pool quote was then about 47% too high, so cash-out failed with "slippage exceeded". Every buy and cash-out now dry-runs the trade on the chain first and takes its minimum from the program's own answer. The same cash-out then went through for $26.43.
- **A wallet's first trade in a market** (4 Dec 2026). The dry run now creates the wallet's USDC, YES and NO token accounts, as the real trade does, so a first buy no longer fails.
- **Loading real Jupiter Perps positions** (4 Dec 2026). Live mainnet longs and shorts load by wallet address. Shorts are told they don't need crash cover.
- **Connected wallets** (4 Dec 2026). A browser wallet funded from the PREDICT faucet shows its test USDC, buys cover and cashes out.
- **Opening a market from the browser** (4 Dec 2026). The admin wallet opened a 7-minute test market from `/admin`, and it showed up in the app. A visitor sees the page locked.
- **Full flow in a real browser** (4 Dec 2026). Steps: new test wallet → buy cover → cash out → buy again → prove the crash with a live Pyth price → settle → claim. Every step confirmed on-chain.
- **Program rules.** A stranger can settle after the end, and a real Pyth price proves a touch. The program refuses everything it should: a stranger creating a market, a fake price account, a price from outside the market's time, a price above the strike, settling early or twice, and sending fees to anyone but the admin. See `scripts/ownership.ts` and `scripts/touch.ts`.
- **Keeper, end to end.** It creates a market from Pyth and CoinGecko, settles it after cross-checking CoinGecko, and collects its pool money.
- **Unit tests.** 43 for the risk and value math (`packages/core`), 11 for the data clients (`packages/data`), 7 for the market helpers (`packages/markets`), plus Rust tests in the program.

The Proof page links 14 of the earlier transactions so anyone can check them.

### Who can open markets

Only the admin wallet. Our program refuses anyone else, on purpose: it keeps every market the same, with the strike taken from the live Pyth price, starting odds from a year of history, and settlement by the program. Anyone can trade in a market, prove a crash, and settle it. The keeper bot opens the daily market. The admin can also open one from `/admin`.

## How it works

1. **Price the risk.** From your position we work out your liquidation price and how far SOL is from it. If you load from Jupiter Perps, we use Jupiter's own liquidation price.
2. **Open a market.** Each day the keeper opens a 24-hour market on the [PREDICT pm-AMM](https://predict-pm-amm.dev/). Its strike is 5% below the live Pyth price. It starts at how often SOL fell 5% within a day over the last year: about 1 day in 10 (Data by CoinGecko API).
3. **Prove a crash.** If SOL touches the strike, anyone can send a signed Pyth price to our program. The program checks the price account, the time window and the strike, then marks the market as touched.
4. **Stop trading.** The pool can only settle after its end time, and until then it would keep selling YES, now certain to win, at the old price. So as soon as a market is touched, the keeper takes its liquidity out of the pool, and every trade is refused from then on. People holding YES or NO are not affected: each pair stays backed by 1 USDC in the market's vault. The app also hides buying and cashing out once a crash is proven.
5. **Settle.** Five minutes after the market ends, anyone can settle it: YES if a touch was proven, NO if not. Winners claim 1 USDC per share.

## How Coingecko API is used

CoinGecko is where Liqline's prices for risk come from. Pyth settles the markets; CoinGecko tells us, and the trader, how likely a crash is and whether cover is fairly priced. The key stays on the server (`COINGECKO_API_KEY`, sent as a header, never in a URL), and every screen that shows this data says "Data by CoinGecko API".

| Endpoint | What we do with it | Where |
|---|---|---|
| `/coins/solana/market_chart/range` | A year of hourly SOL/USD prices, fetched in 90-day chunks so CoinGecko returns hourly points. We count how often SOL fell 5% (or 10%) within 24 hours. | `packages/data` |
| | **Opening price of every market.** The keeper opens each day's market at that historical rate (about 1 day in 10 for 5%). | `scripts/keeper/create-markets.ts` |
| | **Value check.** For every open market, how often SOL fell as far as the strike is below the live price, in the hours the market has left, with a 95% range. The YES price is called cheap, fair or expensive next to it. | market cards, `/api/value`, the assistant |
| | **Position checkup.** How often SOL, BTC or ETH fell as far as a position's liquidation price within a day. | `/checkup`, the assistant |
| | **Settlement cross-check.** Before settling a market NO, the keeper checks CoinGecko's prices over the market's window. If they reached the strike but no Pyth touch was proven, it refuses to settle and raises an alert. | `scripts/keeper/resolve-markets.ts` |
| | **Monitor chart**, and a CoinGecko-vs-Pyth price comparison. | `/monitor` |
| `/search?query=xstock` | The list of tokenized stocks for crash odds, refreshed daily. | `/checkup` |
| `/coins/{id}/market_chart/range` for BTC, ETH and each tokenized stock | **Crash odds for any asset**: how often it fell a chosen percent within 1 hour to 1 week over the last year. | `/checkup`, the assistant |
| `/derivatives` | Funding rates for SOL perpetuals across venues, shown next to your risk. | risk card on `/app` |

The hourly history is cached for an hour and shared across server instances, so visitors don't wait on it. Hourly prices miss drops that recover within the hour, so the app says the real rate is likely a little higher.

## How Solana is used

| Piece | What it does on Solana |
|---|---|
| **Our Anchor program** (`programs/liqline`, `A6rdknGB7Xi6DyvtHJXkYttexem7JPturzeW5g82b8Dk` on devnet) | Creates each market on the PREDICT pm-AMM and owns it through a program address, so no person can settle it. Records a crash from a verified Pyth price inside the market's window. Settles YES or NO from that stored proof alone. Fees can only go to the admin. |
| **PREDICT pm-AMM** | The prediction market and its pool. People buy YES (cover) or NO, cash out, and claim 1 USDC per winning share. Every trade dry-runs on the chain first and takes its minimum output from that answer. |
| **Pyth** | The SOL/USD price that proves crashes and sets each strike, read straight from Pyth's on-chain price account. |
| **Wallets** | Connect a browser wallet, or press "Try with a test wallet" for a new devnet wallet with 1,000 test USDC (PREDICT faucet) and 0.01 SOL for fees (our sponsor). |
| **Keeper** | Opens the daily market, watches Pyth every 5 seconds and proves crashes, pulls its liquidity once a crash is proven, settles, and tops up rounding dust so every winner can claim. |
| **Jupiter Perps** (mainnet, read-only) | Reads any wallet's SOL perp positions and Jupiter's own liquidation prices for the checkup and the risk card. |
| **Proof page** | Every market, trade, touch and settlement is read back from the chain, with explorer links. |

## Built with

- **Solana** and **Anchor**, for our program. Program ID: `A6rdknGB7Xi6DyvtHJXkYttexem7JPturzeW5g82b8Dk` (devnet).
- **PREDICT pm-AMM**, the market and its pool. Our program owns each market and settles it.
- **Pyth**, the SOL/USD price that settles markets. We read the sponsored on-chain price account, so no API key is needed.
- **CoinGecko**, for a year of hourly prices (starting odds, cross-checks, the monitor chart) and venue funding rates.
- **Jupiter Perps**, for reading a wallet's SOL positions (mainnet, read-only).
- **Gemini or Claude**, for the assistant. Its loop is ported from our earlier project, Rift.
- **Next.js 16**, React 19, Tailwind 4 and wallet-adapter, for the web app.

## Project layout

```
programs/liqline     Anchor program (Rust)
packages/core        Risk and pricing math: pure functions with tests
packages/data        CoinGecko and Jupiter clients
packages/markets     Program and pm-AMM helpers, Pyth reader
scripts/             Devnet tests (gate, ownership, touch) and the keeper bot
frontend/            Next.js web app (pages, API routes, assistant)
docs/                Privacy page source
.github/workflows    Keeper: back-to-back 5½-hour runs (off until KEEPER_ENABLED is set)
```

## Run it locally

You need Node 22+, pnpm, and for the program: Rust, the Solana CLI and Anchor 1.2.

```bash
pnpm install
cp .env.example .env          # then fill it in (below)
pnpm test                     # unit tests
cd frontend && pnpm dev       # http://localhost:3000
```

### Settings (`.env`)

| Name | What it's for |
|---|---|
| `NEXT_PUBLIC_CLUSTER` | `devnet` or `mainnet-beta` |
| `NEXT_PUBLIC_RPC_URL` | Solana RPC URL. We use Alchemy: `https://solana-devnet.g.alchemy.com/v2/<key>`. Browsers see it, so restrict the key to the site's domain. Errors never show the key. |
| `HELIUS_API_KEY`, `ALCHEMY_API_KEY` | Server and keeper only. With these set, every call goes to the best provider available: Helius, then Alchemy, then `KEEPER_RPC_URL` / `NEXT_PUBLIC_RPC_URL`, then the public RPC. A provider that is down or out of credits is skipped for a while, and one that refuses a call (Alchemy's free tier refuses `getProgramAccounts`) is skipped for that call only. Browsers use `NEXT_PUBLIC_RPC_URL` first and then `/api/rpc`, a relay through the same failover, so the keys stay on the server. |
| `KEEPER_RPC_URL` | Optional extra RPC URL for the keeper (CI secret). |
| `COINGECKO_API_KEY`, `COINGECKO_API_BASE` | CoinGecko key and its base URL (demo or pro) |
| `KEEPER_KEYPAIR` | Keeper wallet key. Use a dedicated wallet holding only the seed budget. CI secret only. |
| `SPONSOR_KEYPAIR` | Devnet only: a separate small wallet that gives test wallets 0.01 SOL. Never the keeper key. |
| `AGENT_KEYPAIR` | The assistant's own devnet key for cover vaults (needs a little SOL for fees). Our program lets it only buy cover inside a vault owner's limits. Server only. |
| `GEMINI_API_KEY` and/or `ANTHROPIC_API_KEY` | Turns on the assistant. Gemini is the default when both are set. |
| `MARKET_SEED_USDC`, `MARKET_STRIKES`, `LOOKBACK_DAYS` | Keeper settings: pool seed, strike percent, history length |
| `MARKET_ASSETS` | Keeper: which assets get a daily market, e.g. `SOL,BTC,ETH` (default `SOL`). An asset is skipped while its Pyth on-chain price isn't updating. |
| `X402_PAY_TO`, `X402_FACILITATOR_URL` | Paid API: who is paid (default: the keeper address, which needs a token account for each accepted USDC mint) and the facilitator (default `https://x402.org/facilitator`, which serves devnet) |

Never commit `.env` or anything in `.keys/`. Both are in `.gitignore`.

### Keeper and devnet tests

```bash
npx tsx --env-file=.env scripts/keeper/create-markets.ts   # open today's market
npx tsx --env-file=.env scripts/keeper/watch-touches.ts    # watch Pyth for a crash
npx tsx --env-file=.env scripts/keeper/resolve-markets.ts  # settle and collect
pnpm gate                                                  # create → trade → resolve → claim cycle
```

## Limits we know about

- **Trading stops only while the keeper runs.** The pool program allows settling only after a market's end time, so we can't settle the moment a crash is proven. Instead the keeper pulls its liquidity. If the keeper is down when a crash is proven, the pool keeps selling YES at the old price until the keeper's next run.
- **The watcher has a short gap every 5½ hours.** GitHub throttles scheduled runs hard: on 5 and 6 Dec a run scheduled every 15 minutes started only about every 10 hours. So the keeper no longer relies on the schedule. Each run watches Pyth every 5 seconds for about 5½ hours (restarting the watcher if it stops), creates and settles markets every 10 minutes, then starts the next run itself. The gap is the minute a new run takes to install. An hourly schedule restarts the chain if it ever breaks. A quick drop during a gap can go unproven, and the market would then settle NO. Anyone can prove a touch, but someone has to be watching.
- **Pools are small on devnet.** Each market starts with 10 test USDC, so large orders move the price a lot: a big buy can push it close to 100%, and cashing out right away then returns much less than was paid. The app warns you before you buy.
- **Jupiter positions come from mainnet**, while our markets run on devnet for now.
- **History is one opinion.** The value check compares with the last year of hourly prices. Hourly prices miss drops that recover within the hour, and the next day need not look like last year.
- **Stock markets wait on Pyth.** Pyth has a 24/7 feed for each xStock token, but on devnet and mainnet their on-chain accounts stopped updating weeks ago, and our Pyth API key covers crypto feeds only, not stocks. Until a stock feed updates on-chain, the keeper opens no market on it and the app turns buying off. BTC and ETH work today: their devnet prices update every few minutes (ETH: 150,000 updates from 2 to 7 Dec 2026, never more than 10 minutes apart).
- **The paid API runs on devnet.** It takes Circle's devnet USDC, which x402 wallets use by default, or the app's test USDC if a wallet allows that mint. Mainnet needs a facilitator that serves Solana mainnet.
- **Funding data is rough.** CoinGecko rounds funding rates and doesn't say their interval, so we show them without turning them into a daily cost.
- **Keys are set for devnet.** The admin address in the program is the devnet keeper, and the keeper also holds the upgrade key. Both change before mainnet.
- **Some limits are in memory.** The rate limits on the assistant and on test-wallet SOL reset when the server restarts.

## Next

- Mainnet launch, with a new admin key, a dedicated keeper wallet and real USDC pools
- A watcher on its own always-on host, with no gaps at all
- More strikes (10%) and deeper pools

## Privacy

No accounts, no database, no tracking cookies. See [docs/PRIVACY.md](docs/PRIVACY.md).
