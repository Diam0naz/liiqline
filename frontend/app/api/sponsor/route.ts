/**
 * Devnet only: send a new test wallet a little SOL so it can pay transaction fees.
 * The PREDICT faucet gives test USDC but no SOL, so without this a test wallet cannot sign anything.
 * Paid from a dedicated sponsor wallet (SPONSOR_KEYPAIR), never the keeper.
 */
import fs from "node:fs";
import path from "node:path";
import bs58 from "bs58";
import { Connection, Keypair, LAMPORTS_PER_SOL, PublicKey, SystemProgram, Transaction, sendAndConfirmTransaction } from "@solana/web3.js";
import { CLUSTERS } from "@liqline/markets";
import { CLUSTER, RPC_URL } from "@/lib/config";
import { hideKeys } from "@liqline/markets";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

const GIFT = 0.01 * LAMPORTS_PER_SOL; // enough for token accounts and many fees
const ALREADY_FUNDED = 0.005 * LAMPORTS_PER_SOL; // wallets with this much get nothing
const SPONSOR_FLOOR = 0.1 * LAMPORTS_PER_SOL; // stop before the sponsor runs dry
const PER_IP_PER_DAY = 3;
const PER_DAY = 200;
const DAY = 86_400_000;

// Limits live in memory: they reset when the server restarts. Fine for devnet test money.
const byIp = new Map<string, number[]>();
const all: number[] = [];
let genesisChecked = false;

function sponsor(): Keypair | null {
  const raw = process.env.SPONSOR_KEYPAIR?.trim();
  if (raw) return Keypair.fromSecretKey(raw.startsWith("[") ? Uint8Array.from(JSON.parse(raw) as number[]) : bs58.decode(raw));
  // Local development only: the sponsor key file in the repo's .keys folder, never committed.
  const file = path.join(process.cwd(), "..", ".keys", "devnet-sponsor.json");
  if (fs.existsSync(file)) return Keypair.fromSecretKey(Uint8Array.from(JSON.parse(fs.readFileSync(file, "utf8")) as number[]));
  return null;
}

const recent = (list: number[], now: number) => list.filter((t) => now - t < DAY);
const fail = (error: string, status: number) => Response.json({ error }, { status });

export async function POST(req: Request) {
  if (CLUSTER !== "devnet") return fail("SOL for test wallets is only given on devnet", 403);
  const kp = sponsor();
  if (!kp) return fail("No sponsor wallet is set up on this server", 503);

  let wallet: PublicKey;
  try {
    const body = (await req.json()) as { wallet?: unknown };
    wallet = new PublicKey(String(body.wallet));
    if (!PublicKey.isOnCurve(wallet.toBytes())) throw new Error();
  } catch {
    return fail("Send { wallet } with a valid wallet address", 400);
  }

  const now = Date.now();
  const ip = (req.headers.get("x-forwarded-for") ?? "local").split(",")[0]!.trim();
  const mine = recent(byIp.get(ip) ?? [], now);
  if (mine.length >= PER_IP_PER_DAY) return fail("Limit reached: 3 test wallets per day from one address", 429);
  const today = recent(all, now);
  if (today.length >= PER_DAY) return fail("Daily limit for test wallets reached. Try again tomorrow", 429);

  // Retry dropped RPC requests a few times: one network blip shouldn't fail a test wallet.
  const conn = new Connection(RPC_URL, {
    commitment: "confirmed",
    fetch: async (url, init) => {
      for (let i = 0; ; i++) {
        try { return await fetch(url, init); } catch (e) {
          if (i >= 3) throw e;
          await new Promise((r) => setTimeout(r, 500 * (i + 1)));
        }
      }
    },
  });
  let info: Awaited<ReturnType<Connection["getAccountInfo"]>>, left: number;
  try {
    if (!genesisChecked) {
      if ((await conn.getGenesisHash()) !== CLUSTERS.devnet.genesis) return fail("Server RPC is not devnet", 500);
      genesisChecked = true;
    }
    [info, left] = await Promise.all([conn.getAccountInfo(wallet), conn.getBalance(kp.publicKey)]);
  } catch {
    return fail("Couldn't reach the Solana network. Try again in a moment", 502);
  }
  // Only plain wallets: no programs, no accounts owned by a program.
  if (info && (info.executable || !info.owner.equals(SystemProgram.programId) || info.data.length > 0)) return fail("That address is not a plain wallet", 400);
  const has = info?.lamports ?? 0;
  if (has >= ALREADY_FUNDED) return Response.json({ skipped: "already has SOL", sol: has / LAMPORTS_PER_SOL });
  if (left - GIFT < SPONSOR_FLOOR) return fail("The sponsor wallet is empty. Use your own devnet SOL for now", 503);

  // Count the request before sending, so parallel requests cannot slip past the limits.
  byIp.set(ip, [...mine, now]);
  all.splice(0, all.length, ...today, now);
  try {
    const tx = new Transaction().add(SystemProgram.transfer({ fromPubkey: kp.publicKey, toPubkey: wallet, lamports: GIFT }));
    const signature = await sendAndConfirmTransaction(conn, tx, [kp], { commitment: "confirmed" });
    return Response.json({ signature, sol: GIFT / LAMPORTS_PER_SOL });
  } catch (e) {
    // The send failed, so don't count it against the limits.
    byIp.set(ip, mine);
    all.splice(all.lastIndexOf(now), 1);
    return fail(`Sending SOL failed: ${e instanceof Error ? hideKeys(e.message).slice(0, 200) : "unknown"}`, 502);
  }
}
