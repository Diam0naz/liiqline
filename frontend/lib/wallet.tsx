"use client";
import { friendlyError } from "./errors";
/**
 * One signer for the whole app: a browser wallet (Phantom, Solflare) or, on devnet only,
 * a test wallet kept in this browser and funded by the PREDICT faucet (USDC) and our sponsor route (SOL for fees).
 */
import { createContext, useCallback, useContext, useEffect, useMemo, useState, type ReactNode } from "react";
import bs58 from "bs58";
import { AnchorProvider } from "@anchor-lang/core";
import { ConnectionProvider, WalletProvider, useAnchorWallet, useConnection } from "@solana/wallet-adapter-react";
import { WalletModalProvider } from "@solana/wallet-adapter-react-ui";
import { PhantomWalletAdapter } from "@solana/wallet-adapter-phantom";
import { SolflareWalletAdapter } from "@solana/wallet-adapter-solflare";
import { Keypair, PublicKey, Transaction, VersionedTransaction, type ConnectionConfig } from "@solana/web3.js";
import { Liqline } from "@liqline/markets";
import { FAUCET, IS_DEVNET, RPC_URL, USDC, WS_URL } from "./config";
import { failoverFetch } from "@liqline/markets";
import "@solana/wallet-adapter-react-ui/styles.css";

const BURNER_KEY = "liqline-test-wallet";

type AnchorWallet = {
  publicKey: PublicKey;
  signTransaction<T extends Transaction | VersionedTransaction>(tx: T): Promise<T>;
  signAllTransactions<T extends Transaction | VersionedTransaction>(txs: T[]): Promise<T[]>;
};

function keypairWallet(kp: Keypair): AnchorWallet {
  const sign = <T extends Transaction | VersionedTransaction>(tx: T): T => {
    if (tx instanceof VersionedTransaction) tx.sign([kp]);
    else tx.partialSign(kp);
    return tx;
  };
  return { publicKey: kp.publicKey, signTransaction: async (tx) => sign(tx), signAllTransactions: async (txs) => txs.map(sign) };
}

interface BurnerState {
  keypair: Keypair | null;
  status: "off" | "funding" | "ready" | "error";
  message: string | null;
  start(): void;
  stop(): void;
}
const BurnerContext = createContext<BurnerState | null>(null);

function BurnerProvider({ children }: { children: ReactNode }) {
  const { connection } = useConnection();
  const [keypair, setKeypair] = useState<Keypair | null>(null);
  const [status, setStatus] = useState<BurnerState["status"]>("off");
  const [message, setMessage] = useState<string | null>(null);

  // Restore a test wallet used before in this browser.
  useEffect(() => {
    if (!IS_DEVNET) return;
    const saved = localStorage.getItem(BURNER_KEY);
    if (saved) {
      try { setKeypair(Keypair.fromSecretKey(bs58.decode(saved))); setStatus("ready"); } catch { localStorage.removeItem(BURNER_KEY); }
    }
  }, []);

  const start = useCallback(async () => {
    if (!IS_DEVNET) return;
    let kp = keypair;
    if (!kp) {
      kp = Keypair.generate();
      localStorage.setItem(BURNER_KEY, bs58.encode(kp.secretKey));
      setKeypair(kp);
    }
    setStatus("funding");
    setMessage(null);
    const wallet = kp.publicKey.toBase58();
    const post = async (url: string, body: object, name: string) => {
      try {
        const res = await fetch(url, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body) });
        const out = (await res.json().catch(() => ({ error: `the server answered ${res.status}` }))) as { signature?: string; error?: string };
        if (!res.ok) throw new Error(out.error ?? `${res.status}`);
        if (out.signature) await connection.confirmTransaction(out.signature, "confirmed");
        return null;
      } catch (e) {
        return `${name}: ${friendlyError(e)}`;
      }
    };
    // Test USDC from the PREDICT faucet, and a little SOL for fees from our sponsor route.
    const errors = (await Promise.all([
      post(FAUCET, { wallet, role: "player" }, "USDC faucet"),
      post("/api/sponsor", { wallet }, "SOL for fees"),
    ])).filter((m): m is string => m !== null);
    // A refusal (for example one claim per hour) is fine if the wallet already has funds.
    const [usdc, sol] = await Promise.all([
      connection.getTokenAccountBalance((await import("@solana/spl-token")).getAssociatedTokenAddressSync(USDC, kp.publicKey)).then((b) => Number(b.value.uiAmount)).catch(() => 0),
      connection.getBalance(kp.publicKey).catch(() => 0),
    ]);
    setStatus(usdc > 0 && sol > 0 ? "ready" : "error");
    setMessage(errors.length ? errors.join(" · ") : null);
  }, [connection, keypair]);

  const stop = useCallback(() => setStatus((s) => (s === "off" ? s : "off")), []);
  const value = useMemo(() => ({ keypair, status, message, start, stop }), [keypair, status, message, start, stop]);
  return <BurnerContext.Provider value={value}>{children}</BurnerContext.Provider>;
}

export function Providers({ children }: { children: ReactNode }) {
  const wallets = useMemo(() => [new PhantomWalletAdapter(), new SolflareWalletAdapter()], []);
  // The site's RPC first; if it fails or runs out of credits, our server's relay, which picks the best provider
  // it has keys for. Keys for those stay on the server.
  const config = useMemo(() => {
    const failover = failoverFetch([{ name: "site RPC", url: RPC_URL }, { name: "Liqline relay", url: "/api/rpc" }],
      (event, detail) => console.info(event, detail));
    return { commitment: "confirmed" as const, wsEndpoint: WS_URL, fetch: failover.fetch as ConnectionConfig["fetch"] };
  }, []);
  return (
    <ConnectionProvider endpoint={RPC_URL} config={config}>
      <WalletProvider wallets={wallets} autoConnect>
        <WalletModalProvider>
          <BurnerProvider>{children}</BurnerProvider>
        </WalletModalProvider>
      </WalletProvider>
    </ConnectionProvider>
  );
}

export function useBurner(): BurnerState {
  const b = useContext(BurnerContext);
  if (!b) throw new Error("useBurner outside Providers");
  return b;
}

/** The active signer: a browser wallet if connected, else the test wallet if switched on. */
export function useSigner() {
  const { connection } = useConnection();
  const extension = useAnchorWallet();
  const burner = useBurner();
  return useMemo(() => {
    const wallet: AnchorWallet | null = extension ?? (burner.status === "ready" && burner.keypair ? keypairWallet(burner.keypair) : null);
    if (!wallet) return { publicKey: null, liqline: null, kind: null } as const;
    const provider = new AnchorProvider(connection, wallet, { commitment: "confirmed" });
    return { publicKey: wallet.publicKey, liqline: new Liqline(provider, USDC), kind: extension ? ("wallet" as const) : ("test" as const) };
  }, [connection, extension, burner.status, burner.keypair]);
}
