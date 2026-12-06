/**
 * Settle ended markets, then collect the keeper's pool money and the program's fees.
 * Before settling NO, cross-check CoinGecko: if its prices reached the strike but no touch was
 * proven, do not settle; raise an alert (exit code 2) so a person can look.
 * Settling is permissionless on-chain, so anyone else could still settle: the alert is for us.
 */
import { createTransferInstruction, getAssociatedTokenAddressSync } from "@solana/spl-token";
import { Transaction, sendAndConfirmTransaction } from "@solana/web3.js";
import { priceRange } from "../../packages/data/src/index";
import { GRACE_SECS, assetOfFeed, authorityPda, listCrashMarkets } from "../../packages/markets/src/index";
import { chainNow, log, redact, setup } from "./env";

async function main(): Promise<void> {
  const { conn, kp, liq } = await setup();
  const base = process.env.COINGECKO_API_BASE, key = process.env.COINGECKO_API_KEY;
  if (!base || !key) throw new Error("CoinGecko env missing");
  const now = await chainNow(conn);
  let alerts = 0;

  for (const c of await listCrashMarkets(conn)) {
    const m = await liq.pm.fetchMarket(c.market);
    if (!m) continue;
    const id = c.market.toBase58();

    if (!m.resolved) {
      if (now <= c.endTs + GRACE_SECS) continue;
      if (!c.touched) {
        const coin = assetOfFeed(c.feed).coingecko;
        if (!coin) {
          alerts++;
          log("ALERT", { market: id, reason: "market's feed has no CoinGecko id to cross-check: not settling", feed: c.feed });
          continue;
        }
        const points = (await priceRange({ base, key }, c.startTs, c.endTs, coin)).filter(([ms]) => ms / 1000 >= c.startTs && ms / 1000 <= c.endTs);
        const low = points.length ? Math.min(...points.map(([, p]) => p)) : null;
        if (low !== null && low <= c.strike) {
          alerts++;
          log("ALERT", { market: id, reason: "CoinGecko reached the strike but no Pyth touch was proven: not settling", coingeckoLow: low, strike: c.strike, points: points.length });
          continue;
        }
        log("crosscheck", { market: id, coin, coingeckoLow: low, strike: c.strike, points: points.length, note: points.length ? "agrees: no touch" : "no CoinGecko points in window" });
      }
      log("resolved", { market: id, outcome: c.touched ? "YES" : "NO", signature: await liq.resolve(c.market) });
    }

    // Collect our pool money, only from settled markets. Each step is skipped once there is nothing left.
    const settled = await liq.pm.fetchMarket(c.market);
    if (!settled?.resolved) continue;

    // The pool's rounding can leave its vault a few millionths of a USDC short of the winning shares,
    // and then the last person to claim would fail (pm-AMM error 6015). Top up that dust, at most 1 cent.
    const winMint = settled.winningSide === 1 ? liq.pm.yesMint(c.market) : liq.pm.noMint(c.market);
    const vaultAta = liq.pm.marketVault(c.market);
    const [supply, inVault] = await Promise.all([
      conn.getTokenSupply(winMint).then((s) => Number(s.value.amount)),
      conn.getTokenAccountBalance(vaultAta).then((b) => Number(b.value.amount)),
    ]);
    const short = supply - inVault;
    if (short > 0 && short <= 10_000) {
      const tx = new Transaction().add(createTransferInstruction(getAssociatedTokenAddressSync(liq.usdc, kp.publicKey), vaultAta, kp.publicKey, short));
      log("vault-topped-up", { market: id, usdc: short / 1e6, signature: await sendAndConfirmTransaction(conn, tx, [kp], { commitment: "confirmed" }) });
    } else if (short > 10_000) {
      alerts++;
      log("ALERT", { market: id, reason: "vault is short of the winning shares by more than 1 cent", shortUsdc: short / 1e6 });
    }
    const lp = await liq.pm.fetchLpPosition(c.market, kp.publicKey);
    if (lp && !lp.shares.isZero()) {
      try { await liq.pm.send.claimLpResiduals(c.market); } catch (e) {
        if (!/NoResidualsToClaim|6011|0x177b/.test(String(e))) throw e;
      }
    }
    const held = await Promise.all([liq.pm.yesMint(c.market), liq.pm.noMint(c.market)].map((mint) =>
      conn.getTokenAccountBalance(getAssociatedTokenAddressSync(mint, kp.publicKey)).then((b) => Number(b.value.amount)).catch(() => 0)));
    if (held.some((n) => n > 0)) log("collected", { market: id, signature: await liq.pm.send.claimWinnings(c.market) });
  }

  const fees = getAssociatedTokenAddressSync(liq.usdc, authorityPda(), true);
  const feeBal = await conn.getTokenAccountBalance(fees).then((b) => Number(b.value.amount)).catch(() => 0);
  if (feeBal > 0) log("fees", { usdc: feeBal / 1e6, signature: await liq.withdrawFees(getAssociatedTokenAddressSync(liq.usdc, kp.publicKey)) });
  if (alerts) process.exit(2);
}
main().then(() => process.exit(0)).catch((e) => { log("error", { error: redact(e) }); process.exit(1); });
