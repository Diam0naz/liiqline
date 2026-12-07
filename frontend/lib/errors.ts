/**
 * Turns any error (wallet, RPC, our program, the pm-AMM pool, our API routes) into one plain sentence.
 * The raw text still goes to the browser console for debugging.
 */

import { hideKeys } from "@liqline/markets";

const PM_AMM = "GV1FMGHRYBjQLaghE5fnGuYCuCcpdt3GD5xEX3TwN16y";
const LIQLINE = "A6rdknGB7Xi6DyvtHJXkYttexem7JPturzeW5g82b8Dk";

/** pm-AMM pool errors that a trader can actually hit. */
const POOL: Record<number, string> = {
  6000: "This market has already settled, so it can't be traded. You can claim if you hold the winning side.",
  6001: "This market hasn't settled yet, so there's nothing to claim. Try again after it settles.",
  6002: "This market has ended, so trading is closed. It can be settled 5 minutes after it ends.",
  6003: "This market hasn't ended yet.",
  6004: "The pool doesn't have enough liquidity for this trade. Try a smaller amount.",
  6005: "The price moved before your trade went through. Refresh and try again.",
  6006: "Your wallet doesn't hold enough of this token for that trade.",
  6007: "The price moved before your trade went through. Refresh and try again.",
  6009: "That trade would push the price past 0% or 100%. Try a smaller amount.",
  6010: "That amount is too large for the pool to work out. Try a smaller amount.",
  6013: "That amount isn't valid. Enter a number above zero.",
  6014: "Those shares are on the losing side, so they pay nothing.",
  6015: "The pool can't pay that much right now. Try a smaller amount.",
  6016: "The market name is too long (64 bytes at most).",
  6035: "Markets must last between 5 minutes and 30 days.",
};

/** Our Liqline program's errors. */
const OURS: Record<number, string> = {
  6000: "The strike price must be above zero.",
  6001: "This market can be settled 5 minutes after it ends, not before.",
  6002: "Only the admin wallet can open markets.",
  6003: "That isn't a verified Pyth SOL/USD price. Refresh and try again.",
  6004: "The latest Pyth price is from outside this market's time window.",
  6005: "SOL hasn't reached the strike, so there's no crash to prove yet.",
  6006: "A token account doesn't match this market. Refresh and try again.",
  6007: "This key isn't the vault's assistant, or the assistant has been switched off.",
  6008: "The assistant's permission for this vault has expired. Set new rules to turn it back on.",
  6009: "This market isn't open for cover: it has ended, or the crash is already proven.",
  6010: "That's more than the assistant may spend in one buy. Change the vault's rules to allow more.",
  6011: "That's more than the assistant may spend today. The limit resets at midnight UTC.",
  6012: "The price per share is above the vault's limit, so the assistant didn't buy.",
  6013: "Those rules aren't valid: set a price limit from 0.01% to 100%, a per-buy limit no larger than the daily one, and an end date in the future.",
};

function raw(e: unknown): string {
  if (e instanceof Error) {
    const logs = (e as { logs?: unknown }).logs;
    return `${e.name} ${e.message} ${Array.isArray(logs) ? logs.join(" ") : ""}`;
  }
  return typeof e === "string" ? e : JSON.stringify(e) ?? String(e);
}

export function friendlyError(e: unknown): string {
  const text = raw(e);
  if (typeof console !== "undefined") console.error(e);

  // A program refused the transaction: say which rule, in words.
  const custom = /Program (\w{32,44}) failed: custom program error: 0x([0-9a-f]+)/i.exec(text)
    ?? /"Custom":\s*(\d+)/.exec(text);
  if (custom) {
    const program = custom.length === 3 ? custom[1] : undefined;
    const code = custom.length === 3 ? parseInt(custom[2]!, 16) : Number(custom[1]);
    const table = program === LIQLINE ? OURS : program === PM_AMM ? POOL : text.includes(LIQLINE) && !text.includes(PM_AMM) ? OURS : POOL;
    if (table[code]) return table[code]!;
  }
  // Anchor framework errors (same numbers in every Anchor program).
  if (custom && [3012, 3007].includes(custom.length === 3 ? parseInt(custom[2]!, 16) : Number(custom[1]))) {
    return "A token account this trade needs doesn't exist yet. Refresh and try again.";
  }
  const anchor = /Error Code: (\w+)/.exec(text)?.[1];
  if (anchor === "SlippageExceeded" || anchor === "InsufficientOutput") return POOL[6007]!;

  if (/User rejected|rejected the request|declined|denied|cancel+ed by user/i.test(text)) return "You cancelled this in your wallet. Nothing was sent.";
  if (/WalletNotConnected|wallet not connected|No wallet/i.test(text)) return "Connect a wallet first, or use a test wallet.";
  if (/WalletSignTransactionError|WalletSendTransactionError/i.test(text)) return "Your wallet couldn't sign this. Check it's unlocked and set to devnet, then try again.";
  if (/insufficient lamports|insufficient funds for (fee|rent)|Attempt to debit an account but found no record|0x1\b/i.test(text)) return "Not enough SOL to pay the network fee. Get a little test SOL and try again.";
  if (/insufficient funds/i.test(text)) return "Your wallet doesn't have enough for this.";
  if (/exceeded CUs meter|ComputeBudgetExceeded|compute units/i.test(text)) return "The transaction ran out of compute. Try a smaller amount.";
  // Not confirmed in time: it may still land, so never say "nothing was charged" here.
  if (/was not confirmed in|TransactionExpiredTimeout|timed? ?out|ETIMEDOUT/i.test(text)) return "The network is slow, so we couldn't confirm this in time. It may still go through: refresh in a minute and check before trying again.";
  if (/Blockhash not found|block height exceeded|TransactionExpiredBlockheight/i.test(text)) return "The network took too long and the transaction expired. Nothing was charged. Try again.";
  if (/429|Too many requests|rate limit/i.test(text)) return "Too many requests right now. Wait a few seconds and try again.";
  if (/Failed to fetch|fetch failed|NetworkError|ECONNRESET|ENOTFOUND|Load failed/i.test(text)) return "Couldn't reach the network. Check your connection and try again.";
  if (/no RPC configured/i.test(text)) return "The server isn't set up to read the chain yet (no RPC URL).";
  if (/CoinGecko is not configured/i.test(text)) return "Price history isn't available: the server has no CoinGecko key yet.";
  if (/AccountNotFound|could not find account|Account does not exist/i.test(text)) return "An account this needs doesn't exist yet. If you just funded the wallet, wait a few seconds and try again.";
  if (/Simulation failed|simulation failed/i.test(text)) return "The network rejected this transaction in a dry run, so nothing was sent. Refresh and try again.";

  // Our own messages are already plain sentences: keep them, without stack noise or API keys.
  if (/\b429\b|max usage reached|Too Many Requests|rate limit/i.test(text)) return "The network provider we read the chain through is busy or over its limit right now. Try again in a minute.";
  const msg = hideKeys(e instanceof Error ? e.message : typeof e === "string" ? e : "").trim();
  if (msg && msg.length <= 160 && !/0x[0-9a-f]{3,}|\bat\b.*:\d+:\d+|is not a function|undefined|null/i.test(msg)) {
    return msg.charAt(0).toUpperCase() + msg.slice(1) + (/[.!?]$/.test(msg) ? "" : ".");
  }
  const detail = hideKeys(e instanceof Error ? `${e.name}: ${e.message}` : String(e)).replace(/\s+/g, " ").slice(0, 120);
  return `Something went wrong. Refresh the page and try again. If it keeps happening, tell us what you were doing. (Details: ${detail})`;
}
