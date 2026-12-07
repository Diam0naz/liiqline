Liqline: crash cover for perp traders, priced with CoinGecko data and settled on Solana

Live app (devnet): https://liqline-rose.vercel.app
Code: https://github.com/Diam0naz/liiqline

THE PROBLEM
A leveraged long on SOL can be wiped out by one fast drop. Traders can see their liquidation price, but not how likely it is to be hit, and there is no simple way to insure against it.

WHAT LIQLINE DOES
Liqline runs short crash markets: "Will SOL touch $54.19 (5% below now) in the next 24 hours?" YES pays 1 USDC per share if it does. A trader buys YES as cover: if the crash that would liquidate them happens, the cover pays out.

- Markets trade on the PREDICT pm-AMM. Our Anchor program creates each one and owns it through a program address, so no person can decide the outcome.
- A crash is proven with a verified Pyth price published inside the market's window. Anyone can send that proof, and anyone can settle once the market ends.
- A keeper opens a market every day, watches Pyth every 5 seconds, proves crashes, and pulls its liquidity after a proven crash so the pool stops selling YES at a stale price.

HOW COINGECKO DATA IS USED
CoinGecko answers the trader's real question: how likely is this, and is the cover fairly priced? (Data by CoinGecko API.)
- Opening odds: each market opens at how often SOL fell that far within a day over the last year of hourly prices.
- Value check: on every open market, the YES price is compared with how often the asset fell that far in the hours left, with a 95% range, and called cheap, fair or expensive.
- Position checkup: paste any wallet address. Liqline reads its SOL, BTC and ETH perp positions on Jupiter Perps, shows how far each can fall before liquidation, how often it has fallen that far in a day, and which cover on the same asset pays first, sized to the position.
- Crash odds: SOL, BTC, ETH and 25 tokenized stocks, any fall, any window from 1 hour to 1 week.
- Settlement safety: before settling a market NO, the keeper checks CoinGecko's prices for the window. If they reached the line but no crash was proven, it refuses to settle and raises an alert. It caught a test market whose strike came from a stale price.
- Perp funding rates from CoinGecko derivatives data.

WALLET INTERFACE
- Connect Phantom or Solflare, or press one button for a funded devnet test wallet.
- Load a position, see the risk in plain words, buy cover, cash out, prove a crash, settle and claim: one button each.
- Cover vault: set aside a budget, and set the most per buy, the most per day, the highest price per share and an end date. Our program enforces every limit on-chain. Shares stay in the vault and only the owner can withdraw.

AI AGENTS
- An assistant on every page reads your position and the value check, names its sources, and explains your risk. It can buy cover from your vault with its own key after you sign a 24-hour permission, one buy per message. It won't buy cover the value check calls expensive unless you say so, and the program refuses anything outside your limits.
- Paid API for other agents over x402: crash odds ($0.01), every open market with its value check ($0.01), a wallet checkup ($0.02), and a cover trade ($0.03): an unsigned buy of the cover sized to a wallet's position, which the agent signs and sends. So agents trading for people can buy cover, not just data; each buy pays the pool's 2% fee. Paid in USDC on Solana; the facilitator pays the network fee, and a failed request costs nothing. Listed for x402 Bazaar discovery.

BEYOND SOL
Markets can now settle on any Pyth feed, fixed for the market's life: a SOL price can never settle a BTC market. On feeds other than SOL, Pyth's whole confidence band must reach the line, so one thin trade can't fake a crash. BTC and ETH markets run daily. Tokenized-stock markets are built and tested, and open once Pyth's on-chain stock prices update.

TESTED ON DEVNET, WITH RECORDS IN THE REPO
- Full flow in a real browser: buy cover, prove a crash with a live Pyth price, settle, claim.
- Cover vault: 10 checks, including refused over-limit buys, a stranger's buy and an assistant withdrawal.
- Markets on other feeds: 9 checks, including a SOL price refused on a BTC market and a stale stock price refused.
- Paid API on the live site: 7 checks, each price charged exactly on-chain, a bad request charged nothing.
- Cover trade on the live site: an agent paid, signed and sent the buy, and got the shares (4 checks).
- Unit tests for the risk math, data and market code.

RELIABILITY
Every chain call goes to the best RPC available (Helius, Alchemy, public), skipping one that is down or out of credits. Browsers use a server relay, so API keys never reach them.

LIMITS
Devnet, small pools. Positions are read from mainnet Jupiter Perps. The keeper has a one-minute gap every 5.5 hours. Hourly history misses drops that recover within the hour.

NEXT
Mainnet with a fresh admin key, tokenized-stock markets once Pyth's feeds update, an always-on watcher, and deeper pools.
