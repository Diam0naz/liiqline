/** Read-only: parse live Jupiter SOL positions and compare the venue liquidation price with our estimate. */
import { Connection, PublicKey } from "@solana/web3.js";
import { liquidationPrice } from "../packages/core/src/index";
import { fetchJupiterSolPositions } from "../packages/data/src/index";

const JUP = new PublicKey("PERPHjGBqRHArX4DySjwM6UJHiR3sWAatqfdBS2qQJu");
// Jupiter's max leverage is 250x on SOL as far as we know, i.e. 0.4% maintenance. Only for this rough comparison.
const M = 0.004;

async function main(): Promise<void> {
  const conn = new Connection(`https://mainnet.helius-rpc.com/?api-key=${process.env.HELIUS_API_KEY}`, "confirmed");
  const sigs = (await conn.getSignaturesForAddress(JUP, { limit: 40 })).filter((s) => !s.err);
  const wallets = new Set<string>();
  for (const s of sigs.slice(0, 25)) {
    const t = await conn.getTransaction(s.signature, { maxSupportedTransactionVersion: 0 });
    const first = t?.transaction.message.staticAccountKeys[0];
    if (first) wallets.add(first.toBase58());
  }
  let shown = 0, checked = 0;
  for (const w of wallets) {
    checked++;
    for (const p of await fetchJupiterSolPositions(w)) {
      const est = liquidationPrice({ side: p.side, size: p.size, entry: p.entry, collateral: p.collateral }, M);
      console.log(`${p.side} ${p.size.toFixed(2)} SOL @ ${p.entry} | mark ${p.mark} | venue liq ${p.venueLiquidationPrice} | our estimate ${est?.toFixed(2) ?? "none"} | ${p.leverage}x`);
      if (++shown >= 4) break;
    }
    if (shown >= 4) break;
  }
  console.log(`wallets checked ${checked}, positions shown ${shown}`);
}
main().catch((e) => {
  console.error(String(e).split(process.env.HELIUS_API_KEY ?? "\u0000").join("***"));
  process.exit(1);
});
