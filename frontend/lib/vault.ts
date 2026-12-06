import "server-only";
/**
 * The assistant's side of the cover vault. The server holds the assistant's own key (AGENT_KEYPAIR), which our
 * program lets do one thing: buy YES in an open Liqline market with a vault's USDC, into that vault, within the
 * owner's rules. It can't withdraw, and every rule is checked on-chain, so the key holds no one's money.
 */
import { AnchorProvider, Wallet } from "@anchor-lang/core";
import { getAccount } from "@solana/spl-token";
import { ComputeBudgetProgram, Keypair, PublicKey, Transaction, TransactionMessage, VersionedTransaction } from "@solana/web3.js";
import bs58 from "bs58";
import { CLUSTERS, Liqline, type CoverVault, type Cluster } from "@liqline/markets";
import { connection } from "./checkup";

let kp: Keypair | null | undefined;
export function agentKeypair(): Keypair | null {
  if (kp !== undefined) return kp;
  const raw = process.env.AGENT_KEYPAIR?.trim();
  kp = raw ? Keypair.fromSecretKey(raw.startsWith("[") ? Uint8Array.from(JSON.parse(raw) as number[]) : bs58.decode(raw)) : null;
  return kp;
}

const cluster = () => (process.env.NEXT_PUBLIC_CLUSTER || "devnet") as Cluster;
function liq(): Liqline {
  const k = agentKeypair();
  if (!k) throw new Error("The assistant has no key on this server, so it can't buy through a vault.");
  return new Liqline(new AnchorProvider(connection(), new Wallet(k), { commitment: "confirmed" }), CLUSTERS[cluster()].usdc);
}

export interface VaultView {
  vault: string;
  exists: boolean;
  rules: CoverVault | null;
  /** True if the vault lets this server's assistant buy right now (right key, not expired). */
  assistantAllowed: boolean;
  usdc: number;
  leftToday: number;
}

export async function readVault(owner: PublicKey): Promise<VaultView> {
  const l = liq();
  const v = l.vaultAccounts(owner);
  const rules = await l.fetchVault(owner);
  const usdc = await getAccount(connection(), v.usdc).then((a) => Number(a.amount)).catch(() => 0);
  const now = Math.floor(Date.now() / 1000), day = Math.floor(now / 86_400);
  const spent = rules && rules.day === day ? rules.spentToday : 0;
  return {
    vault: v.vault.toBase58(), exists: !!rules, rules, usdc,
    assistantAllowed: !!rules && rules.agent.equals(agentKeypair()!.publicKey) && now < rules.expiresTs,
    leftToday: rules ? Math.max(0, rules.maxPerDay - spent) : 0,
  };
}

/**
 * Buy `usdcIn` (raw) of YES for `owner`'s vault. A dry run first gives the expected shares; the buy then
 * requires at least 97% of them. Returns the signature and the shares received.
 */
export async function vaultBuy(owner: PublicKey, market: PublicKey, usdcIn: number): Promise<{ signature: string; shares: number }> {
  const l = liq(), agent = agentKeypair()!, conn = connection();
  const v = l.vaultAccounts(owner, market);
  const setup = [ComputeBudgetProgram.setComputeUnitLimit({ units: 1_400_000 }), ...l.vaultAtaIxs(agent.publicKey, owner, market)];
  const before = await getAccount(conn, v.yes!).then((a) => Number(a.amount)).catch(() => 0);

  const { blockhash } = await conn.getLatestBlockhash();
  const dry = new VersionedTransaction(new TransactionMessage({ payerKey: agent.publicKey, recentBlockhash: blockhash, instructions: [...setup, await l.agentBuyIx(agent.publicKey, owner, market, usdcIn, 0)] }).compileToV0Message());
  const sim = await conn.simulateTransaction(dry, { sigVerify: false, replaceRecentBlockhash: true, accounts: { encoding: "base64", addresses: [v.yes!.toBase58()] } });
  if (sim.value.err) {
    const log = sim.value.logs?.filter((x) => x.includes("Error Message") || x.includes("failed")).shift();
    throw new Error(`Program ${log?.includes("pm_amm") ? "GV1FMGHRYBjQLaghE5fnGuYCuCcpdt3GD5xEX3TwN16y" : "A6rdknGB7Xi6DyvtHJXkYttexem7JPturzeW5g82b8Dk"} failed: ${log ?? JSON.stringify(sim.value.err)}`);
  }
  const data = Buffer.from(sim.value.accounts?.[0]?.data?.[0] ?? "", "base64");
  const expected = data.length >= 72 ? Number(data.readBigUInt64LE(64)) - before : 0;
  if (!(expected > 0)) throw new Error("The pool would give nothing for this buy.");

  const tx = new Transaction().add(...setup, await l.agentBuyIx(agent.publicKey, owner, market, usdcIn, Math.floor(expected * 0.97)));
  const signature = await l.provider.sendAndConfirm(tx, [], { commitment: "confirmed" });
  const after = await getAccount(conn, v.yes!).then((a) => Number(a.amount)).catch(() => before);
  return { signature, shares: after - before };
}

// ---------------------------------------------------------------- chat permission

/** The memo program, used only to carry the permission text. The transaction is never sent. */
export const MEMO_PROGRAM = new PublicKey("MemoSq4gqABAXKb96qnH8TysNcWxMyWCqXgDLGmfcHr");
export const SESSION_PREFIX = "Liqline: the assistant may buy cover through my vault until ";

/**
 * The chat request says which wallet it speaks for, but anyone could send any address. Before the assistant
 * spends from a vault, the wallet must have signed this permission (a memo in a transaction that is never sent).
 * Returns the time it runs out, or null if it isn't valid for `wallet` now.
 */
export function verifySession(wallet: string, b64: string | undefined): number | null {
  if (!b64) return null;
  try {
    const tx = Transaction.from(Buffer.from(b64, "base64"));
    const who = new PublicKey(wallet);
    if (!tx.feePayer?.equals(who) || !tx.verifySignatures()) return null;
    const ix = tx.instructions[0];
    if (tx.instructions.length !== 1 || !ix || !ix.programId.equals(MEMO_PROGRAM)) return null;
    const text = ix.data.toString("utf8");
    if (!text.startsWith(SESSION_PREFIX)) return null;
    const until = Math.floor(Date.parse(text.slice(SESSION_PREFIX.length)) / 1000);
    const now = Math.floor(Date.now() / 1000);
    return until > now && until <= now + 86_400 + 300 ? until : null;
  } catch {
    return null;
  }
}
