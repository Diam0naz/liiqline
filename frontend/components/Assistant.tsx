"use client";
import { friendlyError } from "@/lib/errors";
/**
 * The assistant: a chat panel on every page. Ported from Rift's agent screen (co-pilot mode only).
 * It can move you around the app and fill in your position by itself. Anything that sends a
 * transaction shows up as a card with a button: nothing happens until you press it and sign.
 * One exception, off by default: for the browser's test wallet (test money only), the person can let
 * the assistant trade by itself, within a per-buy and per-day USDC limit they set. A real wallet always signs.
 */
import { useCallback, useEffect, useRef, useState } from "react";
import { usePathname, useRouter } from "next/navigation";
import { useConnection } from "@solana/wallet-adapter-react";
import { PublicKey, Transaction, TransactionInstruction } from "@solana/web3.js";
import { getAssociatedTokenAddressSync } from "@solana/spl-token";
import { usdcForShares } from "@liqline/markets";
import { Markdown } from "./Markdown";
import { explorer } from "@/lib/config";
import { usePosition } from "@/lib/position";
import { useSigner } from "@/lib/wallet";
import type { AgentAction, AgentConfig, AgentUiStep, ChatRequest, ChatResponse, Provider } from "@/lib/agent/types";

type Receipt = { summary: string; signature: string };
type Line = { role: "user" | "agent" | "note"; text: string; actions?: AgentAction[]; model?: string; auto?: boolean; receipts?: Receipt[] };

/**
 * Permission for the assistant to buy through this wallet's cover vault, for 24 hours. The wallet signs a memo
 * inside a transaction that is never sent; the server checks the signature, so a chat can't speak for someone
 * else's vault. Kept in this tab only.
 */
const MEMO = new PublicKey("MemoSq4gqABAXKb96qnH8TysNcWxMyWCqXgDLGmfcHr");
const SESSION_PREFIX = "Liqline: the assistant may buy cover through my vault until ";
function useVaultSession(owner: PublicKey | null, sign: ((tx: Transaction) => Promise<Transaction>) | null) {
  const key = owner ? `liqline-vault-session-${owner.toBase58()}` : null;
  const [session, setSession] = useState<{ tx: string; until: number } | null>(null);
  useEffect(() => {
    if (!key) return setSession(null);
    try {
      const s = JSON.parse(sessionStorage.getItem(key) ?? "null") as { tx: string; until: number } | null;
      setSession(s && s.until > Date.now() / 1000 ? s : null);
    } catch { setSession(null); }
  }, [key]);
  const grant = async () => {
    if (!owner || !sign || !key) return;
    const until = Math.floor(Date.now() / 1000) + 86_400;
    const tx = new Transaction().add(new TransactionInstruction({ programId: MEMO, keys: [{ pubkey: owner, isSigner: true, isWritable: false }], data: Buffer.from(SESSION_PREFIX + new Date(until * 1000).toISOString()) }));
    tx.feePayer = owner;
    tx.recentBlockhash = PublicKey.default.toBase58(); // never sent, so no real blockhash is needed
    const signed = await sign(tx);
    const s = { tx: signed.serialize({ requireAllSignatures: true, verifySignatures: false }).toString("base64"), until };
    sessionStorage.setItem(key, JSON.stringify(s));
    setSession(s);
  };
  const revoke = () => { if (key) sessionStorage.removeItem(key); setSession(null); };
  return { session, grant, revoke };
}

/** Auto-trading for the test wallet: settings and today's spend, kept in this browser. */
interface AutoSettings { on: boolean; maxPerTrade: number; maxPerDay: number }
const AUTO_KEY = "liqline-autotrade", SPENT_KEY = "liqline-autotrade-spent";
const today = () => new Date().toISOString().slice(0, 10);
function useAutoTrade() {
  const [settings, setSettings] = useState<AutoSettings>({ on: false, maxPerTrade: 5, maxPerDay: 25 });
  const [spent, setSpent] = useState(0);
  useEffect(() => {
    try {
      const s = JSON.parse(localStorage.getItem(AUTO_KEY) ?? "null") as AutoSettings | null;
      if (s) setSettings(s);
      const d = JSON.parse(localStorage.getItem(SPENT_KEY) ?? "null") as { day: string; usdc: number } | null;
      if (d && d.day === today()) setSpent(d.usdc);
    } catch { /* ignore bad storage */ }
  }, []);
  const save = (s: AutoSettings) => { setSettings(s); localStorage.setItem(AUTO_KEY, JSON.stringify(s)); };
  const addSpend = useCallback((usdc: number) => setSpent((x) => {
    const v = Math.round((x + usdc) * 100) / 100;
    localStorage.setItem(SPENT_KEY, JSON.stringify({ day: today(), usdc: v }));
    return v;
  }), []);
  const leftToday = Math.max(0, Math.round((settings.maxPerDay - spent) * 100) / 100);
  return { settings, save, spent, leftToday, addSpend };
}
type Limits = { maxPerTrade: number; leftToday: number; addSpend(usdc: number): void };

const SUGGESTIONS: Record<string, string[]> = {
  "/": ["What is Liqline?", "How does crash cover work?", "Is this real money?"],
  "/app": ["How close am I to liquidation?", "How much cover would protect my position?", "What should I do next?"],
  "/monitor": ["Is anything wrong right now?", "How close is SOL to the strike?", "Explain this page"],
  "/proof": ["How do I check a market myself?", "What does the replay table show?"],
};

export function Assistant() {
  const path = usePathname();
  const router = useRouter();
  const signer = useSigner();
  const { asset, setAsset, position, setPosition } = usePosition();
  const [open, setOpen] = useState(false);
  const [config, setConfig] = useState<AgentConfig | null>(null);
  const [provider, setProvider] = useState<Provider>("gemini");
  const [lines, setLines] = useState<Line[]>([]);
  const [history, setHistory] = useState<Record<Provider, unknown[]>>({ gemini: [], claude: [] });
  const [input, setInput] = useState("");
  const [busy, setBusy] = useState(false);
  const end = useRef<HTMLDivElement>(null);
  const auto = useAutoTrade();
  const autoOn = auto.settings.on && signer.kind === "test";
  const limits: Limits = { maxPerTrade: auto.settings.maxPerTrade, leftToday: auto.leftToday, addSpend: auto.addSpend };
  const vault = useVaultSession(signer.publicKey, signer.liqline ? (tx) => signer.liqline!.provider.wallet.signTransaction(tx) : null);
  const [vaultError, setVaultError] = useState<string | null>(null);

  useEffect(() => {
    if (!open || config) return;
    fetch("/api/agent").then((r) => r.json()).then((c: AgentConfig) => {
      setConfig(c);
      if (!c.providers.gemini.available && c.providers.claude.available) setProvider("claude");
    }).catch(() => {});
  }, [open, config]);
  // Braces matter: newer browsers return a Promise from scrollIntoView, and React would call it as a cleanup.
  useEffect(() => { end.current?.scrollIntoView({ block: "nearest", behavior: "smooth" }); }, [lines.length, busy]);

  const ready = config && (config.providers.gemini.available || config.providers.claude.available);

  const applyUi = (steps: AgentUiStep[]) => {
    for (const s of steps) {
      if (s.type === "set_position") setPosition({ ...s.position, source: "manual" });
      if (s.type === "navigate") {
        if (s.asset) setAsset(s.asset);
        const target = s.page + (s.section ? `#${s.section}` : "");
        if (s.page !== path) router.push(target);
        if (s.section) setTimeout(() => document.getElementById(s.section!)?.scrollIntoView({ behavior: "smooth", block: "start" }), 400);
      }
    }
  };

  const send = async (text: string) => {
    const message = text.trim();
    if (!message || busy) return;
    setInput("");
    setLines((l) => [...l, { role: "user", text: message }]);
    setBusy(true);
    try {
      const body: ChatRequest = {
        provider, message, history: history[provider],
        context: {
          page: path,
          wallet: signer.publicKey?.toBase58(),
          walletKind: signer.kind ?? undefined,
          autoTrade: autoOn ? { maxPerTrade: auto.settings.maxPerTrade, leftToday: auto.leftToday } : undefined,
          vaultSession: vault.session?.tx,
          asset,
          position: position ? { asset: position.asset ?? "SOL", side: position.side, size: position.size, entry: position.entry, collateral: position.collateral, margin: position.margin, source: position.source, venueLiquidationPrice: position.venueLiquidationPrice } : undefined,
        },
      };
      const res = await fetch("/api/agent", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body) });
      const data = (await res.json()) as ChatResponse & { error?: string };
      if (!res.ok) return setLines((l) => [...l, { role: "note", text: friendlyError(data.error ?? `Request failed (${res.status})`) }]);
      setHistory((h) => ({ ...h, [provider]: data.history }));
      const receipts = data.ui.filter((u): u is Extract<AgentUiStep, { type: "vault_receipt" }> => u.type === "vault_receipt").map(({ summary, signature }) => ({ summary, signature }));
      setLines((l) => [...l, { role: "agent", text: data.reply, actions: data.actions, model: data.model, auto: autoOn, receipts }]);
      applyUi(data.ui);
    } catch {
      setLines((l) => [...l, { role: "note", text: "Couldn't reach the assistant. Check your connection and try again." }]);
    } finally {
      setBusy(false);
    }
  };

  const pick = (p: Provider) => {
    if (p === provider) return;
    setProvider(p);
    if (lines.length) setLines((l) => [...l, { role: "note", text: `Switched to ${p === "claude" ? "Claude" : "Gemini"}. It starts with a fresh context.` }]);
  };

  const reset = () => { setLines([]); setHistory({ gemini: [], claude: [] }); };

  return (
    <>
      {!open && (
        <button onClick={() => setOpen(true)} className="btn fixed right-4 bottom-4 z-50 rounded-full px-5 py-3 text-base" aria-label="Open the assistant">
          Ask Liqline
        </button>
      )}
      {open && (
        <aside className="fixed right-3 bottom-3 z-50 flex max-h-[80vh] w-[min(440px,calc(100vw-24px))] flex-col rounded-xl border-2 border-ink bg-white shadow-[8px_8px_0_0_#000]" aria-label="Assistant">
          <div className="flex items-center justify-between gap-2 border-b-2 border-ink bg-mint px-4 py-3">
            <div>
              <p className="font-display text-lg font-extrabold">Liqline assistant</p>
              <p className="text-[11px]">{autoOn ? "Trading for your test wallet within your limits. Turn it off below." : "Helps you find your way and understand your risk. It only suggests: you sign every action."}</p>
            </div>
            <div className="flex shrink-0 gap-1">
              {lines.length > 0 && <button className="btn-ghost px-2 py-1 text-xs" onClick={reset}>New chat</button>}
              <button className="btn-ghost px-2 py-1 text-xs" onClick={() => setOpen(false)} aria-label="Close the assistant">Close</button>
            </div>
          </div>

          {config && config.providers.gemini.available && config.providers.claude.available && (
            <div className="flex gap-1 border-b-2 border-ink/10 px-4 py-2 text-xs" role="radiogroup" aria-label="Model">
              <span className="label mr-1 self-center">Model</span>
              {(["gemini", "claude"] as Provider[]).map((p) => (
                <button key={p} role="radio" aria-checked={provider === p} onClick={() => pick(p)}
                  className={`rounded border-2 px-2 py-0.5 font-semibold ${provider === p ? "border-ink bg-sun" : "border-ink/20"}`}>
                  {p === "claude" ? "Claude" : "Gemini"}
                </button>
              ))}
            </div>
          )}

          {signer.kind === "test" && (
            <div className="space-y-1 border-b-2 border-ink/10 px-4 py-2 text-xs">
              <label className="flex items-center gap-2 font-semibold">
                <input type="checkbox" checked={auto.settings.on} onChange={(e) => auto.save({ ...auto.settings, on: e.target.checked })} />
                Let the assistant trade for this test wallet
              </label>
              {auto.settings.on && (
                <div className="flex flex-wrap items-center gap-2">
                  <label className="flex items-center gap-1">Max per buy
                    <input className="input w-16 px-1 py-0.5 text-xs" inputMode="decimal" value={auto.settings.maxPerTrade}
                      onChange={(e) => auto.save({ ...auto.settings, maxPerTrade: Math.max(0, Number(e.target.value) || 0) })} /> USDC</label>
                  <label className="flex items-center gap-1">per day
                    <input className="input w-16 px-1 py-0.5 text-xs" inputMode="decimal" value={auto.settings.maxPerDay}
                      onChange={(e) => auto.save({ ...auto.settings, maxPerDay: Math.max(0, Number(e.target.value) || 0) })} /> USDC</label>
                  <span className="text-muted">· {auto.leftToday} left today</span>
                </div>
              )}
              <p className="text-faint">Test money only. With a real wallet you always sign each trade yourself.</p>
            </div>
          )}

          {signer.publicKey && (
            <div className="space-y-1 border-b-2 border-ink/10 px-4 py-2 text-xs">
              {vault.session ? (
                <p className="flex flex-wrap items-center gap-2"><span className="font-semibold">The assistant may buy through your cover vault</span> until {new Date(vault.session.until * 1000).toLocaleTimeString()}, inside the vault&apos;s limits. <button className="underline" onClick={vault.revoke}>Stop</button></p>
              ) : (
                <p className="flex flex-wrap items-center gap-2">
                  <button className="btn-ghost px-2 py-1 text-xs" onClick={() => { setVaultError(null); vault.grant().catch((e) => setVaultError(friendlyError(e))); }}>Let the assistant use my vault</button>
                  <span className="text-faint">Sign once (nothing is sent) so it can buy cover from your vault for 24 hours. <a href="/app#vault">Your vault</a></span>
                </p>
              )}
              {vaultError && <p className="text-amber-dark">{vaultError}</p>}
            </div>
          )}

          <div className="min-h-[14rem] flex-1 space-y-3 overflow-y-auto bg-cream p-4 text-sm" aria-live="polite">
            {config && !ready && <p className="text-amber-dark">The assistant isn't set up on this server yet (it needs a Gemini or Claude API key).</p>}
            {lines.length === 0 && ready && (
              <div>
                <p className="text-muted">Ask anything about Liqline or your position. Try:</p>
                <div className="mt-2 flex flex-wrap gap-2">
                  {(SUGGESTIONS[path] ?? SUGGESTIONS["/app"]!).map((s) => (
                    <button key={s} className="btn-ghost px-2 py-1 text-xs" onClick={() => void send(s)} disabled={busy}>{s}</button>
                  ))}
                </div>
                <p className="mt-3 text-[11px] text-faint">Messages go to an AI provider to answer. Not financial advice. Never share a seed phrase or private key. <a href="/privacy">Privacy</a></p>
              </div>
            )}
            {lines.map((l, i) => <Message key={i} line={l} limits={limits} />)}
            {busy && <p className="text-xs text-muted" role="status">Reading live data…</p>}
            <div ref={end} />
          </div>

          <form className="flex gap-2 border-t-2 border-ink p-3" onSubmit={(e) => { e.preventDefault(); void send(input); }}>
            <label className="sr-only" htmlFor="assistant-input">Message</label>
            <input id="assistant-input" className="input min-w-0 flex-1" placeholder="Ask a question…" value={input} onChange={(e) => setInput(e.target.value)} maxLength={2000} disabled={busy || !ready} />
            <button type="submit" className="btn shrink-0" disabled={busy || !input.trim() || !ready}>Send</button>
          </form>
        </aside>
      )}
    </>
  );
}

function Message({ line, limits }: { line: Line; limits: Limits }) {
  if (line.role === "note") return <p className="text-xs text-amber-dark">{line.text}</p>;
  const mine = line.role === "user";
  return (
    <div className={mine ? "flex justify-end" : ""}>
      <div className={`max-w-[92%] ${mine ? "rounded-lg border-2 border-ink bg-white px-3 py-2" : ""}`}>
        {!mine && <p className="label mb-1 text-mint-dark">Assistant{line.model ? ` · ${line.model}` : ""}</p>}
        <div className="leading-relaxed [overflow-wrap:anywhere]">{mine ? line.text : <Markdown text={line.text} />}</div>
        {line.actions?.map((a) => <ActionCard key={a.id} action={a} auto={!!line.auto} limits={limits} />)}
        {line.receipts?.map((r) => (
          <div key={r.signature} className="mt-2 rounded-lg border-2 border-ink bg-mint/30 p-3 text-xs">
            <p className="label mb-1">Bought by the assistant from your vault</p>
            <p>{r.summary}</p>
            <p className="mt-1">Confirmed · <a href={explorer("tx", r.signature)} target="_blank" rel="noreferrer">view</a></p>
          </div>
        ))}
      </div>
    </div>
  );
}

const LABEL: Record<AgentAction["kind"], string> = { buy_cover: "Buy cover", cash_out: "Cash out", prove_crash: "Prove the crash", settle: "Settle", claim: "Claim" };

/**
 * A proposed transaction. Re-quotes from the chain at the moment it runs, then signs.
 * With auto on (test wallet only) it runs by itself once, and a buy over the limits waits for a press instead.
 */
function ActionCard({ action, auto, limits }: { action: AgentAction; auto: boolean; limits: Limits }) {
  const { connection } = useConnection();
  const { liqline, kind } = useSigner();
  const [state, setState] = useState<{ status: "idle" | "busy" | "done" | "failed" | "held"; text?: string; sig?: string; by?: "assistant" | "you" }>({ status: "idle" });
  const started = useRef(false);
  const autoRun = auto && kind === "test";

  const run = async (byAssistant: boolean) => {
    if (!liqline) return;
    setState({ status: "busy" });
    try {
      const market = new PublicKey(action.market);
      let sig: string;
      if (action.kind === "buy_cover" || action.kind === "cash_out") {
        const account = await liqline.pm.fetchMarket(market);
        if (!account) throw new Error("market not found");
        if (action.kind === "buy_cover") {
          const usdcIn = usdcForShares(account, "yes", Math.ceil((action.shares ?? 0) * 1e6));
          if (usdcIn === null) throw new Error("the pool is too small for that many shares now");
          const cost = usdcIn / 1e6;
          if (byAssistant && (cost > limits.maxPerTrade || cost > limits.leftToday)) {
            setState({ status: "held", text: `This buy costs about ${cost.toFixed(2)} USDC, over your limit (${limits.maxPerTrade} per buy, ${limits.leftToday} left today). Press to buy anyway.` });
            return;
          }
          sig = await liqline.swap(market, "usdcToYes", usdcIn);
          if (byAssistant) limits.addSpend(cost);
        } else {
          const ata = getAssociatedTokenAddressSync(liqline.pm.yesMint(market), liqline.provider.wallet.publicKey);
          const yes = Number((await connection.getTokenAccountBalance(ata)).value.amount);
          if (!yes) throw new Error("you hold no YES shares in this market");
          sig = await liqline.swap(market, "yesToUsdc", yes);
        }
      } else if (action.kind === "prove_crash") sig = await liqline.recordTouch(market, action.feed);
      else if (action.kind === "settle") sig = await liqline.resolve(market);
      else sig = await liqline.pm.send.claimWinnings(market);
      setState({ status: "done", text: "Confirmed", sig, by: byAssistant ? "assistant" : "you" });
    } catch (e) {
      setState({ status: "failed", text: friendlyError(e) });
    }
  };

  // Auto mode: run once, as soon as the card appears.
  useEffect(() => {
    if (!autoRun || started.current || !liqline) return;
    started.current = true;
    void run(true);
  }); // eslint-disable-line react-hooks/exhaustive-deps

  const heading = state.status === "done" ? (state.by === "assistant" ? "Done by the assistant" : "Done")
    : state.status === "busy" && autoRun ? "The assistant is doing this…"
    : state.status === "held" ? "Waiting for you"
    : autoRun ? "Assistant action" : "Proposed · needs your signature";
  return (
    <div className="mt-2 rounded-lg border-2 border-ink bg-white p-3 shadow-[3px_3px_0_0_#000]">
      <p className="label">{heading}</p>
      <p className="mt-1">{action.summary}</p>
      {state.status !== "done" && !(autoRun && state.status === "busy") && (
        <button className="btn mt-2" onClick={() => void run(false)} disabled={!liqline || state.status === "busy"}>
          {state.status === "busy" ? "Waiting for signature…" : state.status === "held" ? `${LABEL[action.kind]} anyway` : state.status === "failed" && autoRun ? `Try ${LABEL[action.kind].toLowerCase()} again` : `${LABEL[action.kind]}: review and sign`}
        </button>
      )}
      {!liqline && <p className="mt-1 text-xs text-amber-dark">Connect a wallet or start a test wallet first.</p>}
      {state.text && <p className={`mt-1 text-xs ${state.status === "failed" ? "text-rose-dark" : ""}`}>{state.text}{state.sig && <> · <a href={explorer("tx", state.sig)} target="_blank" rel="noreferrer">view</a></>}</p>}
    </div>
  );
}
