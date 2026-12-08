/**
 * Paid (x402): a ready-to-sign cover buy for a wallet's perp position. It runs the position checkup, picks the long
 * position to cover (on `asset` if given, else the largest with an open market) and returns an unsigned devnet
 * transaction that buys the YES shares the checkup sized, from `buyer`'s USDC. Nothing is sent: the buyer signs and
 * sends it. Anything that stops the buy is a 4xx, so the agent isn't charged for it.
 *
 * A cold server can take long enough on the checkup that the agent's payment expires before it settles. So the free
 * 402 step starts the checkup in the background, the paid call that follows reuses it, and a build that still runs
 * past BUILD_DEADLINE_MS answers 503 (free) and asks for a retry, which finds the work done.
 */
import { NextResponse, after, type NextRequest } from "next/server";
import { withX402 } from "@x402/next";
import { PublicKey } from "@solana/web3.js";
import { PERP_ASSETS } from "@liqline/data";
import { CoverBuyError, coverBuyTransaction, hideKeys, slippageFor, usdcForShares } from "@liqline/markets";
import { checkup, connection, pmClient } from "@/lib/checkup";
import { priced, server } from "@/lib/x402";

export const dynamic = "force-dynamic";
export const maxDuration = 60;

/** Past this the payment risks expiring, so the agent is told to retry instead (and not charged). */
const BUILD_DEADLINE_MS = 25_000;
/** How long one checkup of a wallet is reused on this server instance. */
const REUSE_MS = 30_000;
const recent = new Map<string, { at: number; result: ReturnType<typeof checkup> }>();
function checkupSoon(wallet: string): ReturnType<typeof checkup> {
  const now = Date.now();
  for (const [k, v] of recent) if (now - v.at >= REUSE_MS) recent.delete(k);
  const hit = recent.get(wallet);
  if (hit) return hit.result;
  const result = checkup(wallet);
  recent.set(wallet, { at: now, result });
  result.catch(() => recent.delete(wallet)); // don't keep a failure
  return result;
}

const fail = (status: number, error: string, extra: object = {}) => NextResponse.json({ error, ...extra }, { status });
const isAddress = (v: string) => { try { return !!v && !!new PublicKey(v); } catch { return false; } };
const num = (v: string | null) => (v === null || v === "" ? null : Number(v));

async function handler(req: NextRequest): Promise<NextResponse<unknown>> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  const late = new Promise<NextResponse<unknown>>((resolve) => {
    timer = setTimeout(() => resolve(NextResponse.json(
      { error: "The server is warming up and this took too long, so you were not charged. Call again in a few seconds: the work is kept for you.", retry_after_seconds: 5 },
      { status: 503, headers: { "Retry-After": "5" } })), BUILD_DEADLINE_MS);
  });
  try { return await Promise.race([build(req), late]); } finally { clearTimeout(timer); }
}

async function build(req: NextRequest): Promise<NextResponse<unknown>> {
  const q = req.nextUrl.searchParams;
  const wallet = (q.get("wallet") ?? "").trim();
  const buyerText = (q.get("buyer") ?? wallet).trim();
  const asset = q.get("asset")?.trim().toUpperCase() || null;
  const sharesAsked = num(q.get("shares")), maxUsdc = num(q.get("max_usdc"));
  if (!isAddress(wallet)) return fail(400, "wallet must be a Solana address: the wallet whose Jupiter Perps position you want to cover");
  if (!isAddress(buyerText)) return fail(400, "buyer must be a Solana address: the wallet that signs and pays for the cover");
  if (asset !== null && !(PERP_ASSETS as readonly string[]).includes(asset)) return fail(400, `asset must be one of ${PERP_ASSETS.join(", ")}`);
  if (sharesAsked !== null && !(sharesAsked > 0 && sharesAsked <= 100_000)) return fail(400, "shares must be a number above 0");
  if (maxUsdc !== null && !(maxUsdc > 0)) return fail(400, "max_usdc must be a number above 0");
  const buyer = new PublicKey(buyerText);

  try {
    const r = await checkupSoon(wallet);
    const longs = r.positions.filter((p) => p.side === "long" && (asset === null || p.asset === asset));
    const coverable = longs.filter((p) => p.cover).sort((a, b) => b.sizeUsd - a.sizeUsd);
    const p = coverable[0];
    if (!p) {
      const why = longs.length ? longs.map((x) => `${x.asset}: ${x.coverNote}`).join(" ") : `No open ${asset ?? "SOL, BTC or ETH"} long on Jupiter Perps for this wallet.`;
      return fail(404, `No cover to build. ${why}`, { positions: r.positions.map((x) => ({ asset: x.asset, side: x.side, summary: x.summary })) });
    }
    const c = p.cover!;
    const market = new PublicKey(c.value.market);
    const account = await pmClient().fetchMarket(market);
    if (!account) return fail(409, "The market was not found on-chain. Try again in a minute.");
    const nowS = Math.floor(Date.now() / 1000);
    if (account.resolved || nowS >= c.value.endTs) return fail(409, "The market just ended. Call again for the next one.");

    const shares = sharesAsked ?? c.shares;
    let usdcIn = usdcForShares(account, "yes", Math.ceil(shares * 1e6), nowS);
    if (usdcIn === null) return fail(422, `The pool is too small to sell ${shares} YES shares. Ask for fewer with shares=, or cap the spend with max_usdc=.`);
    const capped = maxUsdc !== null && usdcIn > Math.round(maxUsdc * 1e6);
    if (capped) usdcIn = Math.round(maxUsdc! * 1e6);

    const slippageBps = slippageFor(c.value.endTs - nowS);
    const tx = await coverBuyTransaction(connection(), pmClient(), buyer, market, usdcIn, slippageBps);
    const yes = (raw: number) => Math.round(raw / 1e4) / 100;
    return NextResponse.json({
      at: Date.now(),
      network: `solana ${process.env.NEXT_PUBLIC_CLUSTER || "devnet"}`,
      wallet,
      buyer: buyer.toBase58(),
      position: { asset: p.asset, side: p.side, size: p.size, leverage: p.leverage, liquidation_price: p.liquidationPrice, mark: p.mark, room_before_liquidation: p.room, summary: p.summary },
      cover: {
        market: c.value.market,
        question: c.value.name,
        strike: c.value.strike,
        ends_at: new Date(c.value.endTs * 1000).toISOString(),
        pays_before_liquidation: c.paysFirst,
        sized_shares: c.shares,
        value_check: { verdict: c.value.verdict, in_words: c.value.words },
        note: p.coverNote,
      },
      transaction: {
        base64: tx.transaction,
        format: "versioned (v0), unsigned",
        signer: buyer.toBase58(),
        usdc_in: usdcIn / 1e6,
        expected_yes_shares: yes(tx.expectedShares),
        min_yes_shares: yes(tx.minShares),
        slippage_bps: slippageBps,
        capped_by_max_usdc: capped,
        recent_blockhash: tx.blockhash,
        last_valid_block_height: tx.lastValidBlockHeight,
        how: "Deserialize with VersionedTransaction.deserialize, sign with the buyer's key and send to a Solana devnet RPC within about a minute (the blockhash expires). The buyer pays the network fee in SOL. Each YES share pays 1 USDC if the price touches the strike before the end; nothing otherwise.",
      },
      fees: "The pool's 2% trading fee is included in usdc_in.",
      sources: r.sources,
    });
  } catch (e) {
    if (e instanceof CoverBuyError) return fail(422, `Can't build this buy: ${e.message}.`);
    return fail(502, e instanceof Error ? hideKeys(e.message) : "The cover build failed");
  }
}

const paid = withX402(handler, priced(3, "Liqline cover trade: for a wallet's SOL, BTC or ETH long on Jupiter Perps, an unsigned devnet transaction that buys the crash cover sized to the position (YES shares in the market on the same asset), with the value check. The buyer signs and sends it.", {
  input: { wallet: "3u4UWHcbdFVCJtNyRpb8gvkLbrvrq8iGJPvBhvZxvMUD", asset: "SOL" },
  inputSchema: {
    properties: {
      wallet: { type: "string", description: "Solana address holding the Jupiter Perps position" },
      buyer: { type: "string", description: "Solana address that signs and pays (default: wallet)" },
      asset: { type: "string", enum: [...PERP_ASSETS], description: "Which position to cover (default: the largest with an open market)" },
      shares: { type: "number", description: "YES shares to buy instead of the sized amount" },
      max_usdc: { type: "number", description: "Spend at most this much USDC" },
    },
    required: ["wallet"],
  },
  output: { example: { cover: { market: "44JWfL7a…", strike: 57.63, value_check: { verdict: "cheap" } }, transaction: { base64: "AQAB…", usdc_in: 3.21, expected_yes_shares: 11.5, min_yes_shares: 11.38 } } },
}), server);

/** The free 402 step comes first: start the wallet's checkup then, so the paid call that follows finds it ready. */
export async function GET(req: NextRequest) {
  const wallet = (req.nextUrl.searchParams.get("wallet") ?? "").trim();
  if (!req.headers.get("payment-signature") && !req.headers.get("x-payment") && isAddress(wallet))
    after(() => checkupSoon(wallet).then(() => undefined, () => undefined));
  return paid(req);
}
