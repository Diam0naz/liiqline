"use client";
/**
 * The assistant: a chat panel on every page. Ported from Rift's agent screen (co-pilot mode only).
 * It can move you around the app and fill in your position by itself. Anything that sends a
 * transaction shows up as a card with a button: nothing happens until you press it and sign.
 */
import { useEffect, useRef, useState } from "react";
import { usePathname, useRouter } from "next/navigation";
import { useConnection } from "@solana/wallet-adapter-react";
import { PublicKey } from "@solana/web3.js";
import { getAssociatedTokenAddressSync } from "@solana/spl-token";
import { minOutput, quoteSwap, usdcForShares } from "@liqline/markets";
import { Markdown } from "./Markdown";
import { explorer } from "@/lib/config";
import { usePosition } from "@/lib/position";
import { useSigner } from "@/lib/wallet";
import type { AgentAction, AgentConfig, AgentUiStep, ChatRequest, ChatResponse, Provider } from "@/lib/agent/types";

type Line = { role: "user" | "agent" | "note"; text: string; actions?: AgentAction[]; model?: string };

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
  const { position, setPosition } = usePosition();
  const [open, setOpen] = useState(false);
  const [config, setConfig] = useState<AgentConfig | null>(null);
  const [provider, setProvider] = useState<Provider>("gemini");
  const [lines, setLines] = useState<Line[]>([]);
  const [history, setHistory] = useState<Record<Provider, unknown[]>>({ gemini: [], claude: [] });
  const [input, setInput] = useState("");
  const [busy, setBusy] = useState(false);
  const end = useRef<HTMLDivElement>(null);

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
          position: position ? { side: position.side, size: position.size, entry: position.entry, collateral: position.collateral, margin: position.margin, source: position.source, venueLiquidationPrice: position.venueLiquidationPrice } : undefined,
        },
      };
      const res = await fetch("/api/agent", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body) });
      const data = (await res.json()) as ChatResponse & { error?: string };
      if (!res.ok) return setLines((l) => [...l, { role: "note", text: data.error ?? `Request failed (${res.status}).` }]);
      setHistory((h) => ({ ...h, [provider]: data.history }));
      setLines((l) => [...l, { role: "agent", text: data.reply, actions: data.actions, model: data.model }]);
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
              <p className="text-[11px]">Helps you find your way and understand your risk. It only suggests: you sign every action.</p>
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
            {lines.map((l, i) => <Message key={i} line={l} />)}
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

function Message({ line }: { line: Line }) {
  if (line.role === "note") return <p className="text-xs text-amber-dark">{line.text}</p>;
  const mine = line.role === "user";
  return (
    <div className={mine ? "flex justify-end" : ""}>
      <div className={`max-w-[92%] ${mine ? "rounded-lg border-2 border-ink bg-white px-3 py-2" : ""}`}>
        {!mine && <p className="label mb-1 text-mint-dark">Assistant{line.model ? ` · ${line.model}` : ""}</p>}
        <div className="leading-relaxed [overflow-wrap:anywhere]">{mine ? line.text : <Markdown text={line.text} />}</div>
        {line.actions?.map((a) => <ActionCard key={a.id} action={a} />)}
      </div>
    </div>
  );
}

const LABEL: Record<AgentAction["kind"], string> = { buy_cover: "Buy cover", cash_out: "Cash out", prove_crash: "Prove the crash", settle: "Settle", claim: "Claim" };

/** A proposed transaction. Re-quotes from the chain at the moment you press it, then asks your wallet to sign. */
function ActionCard({ action }: { action: AgentAction }) {
  const { connection } = useConnection();
  const { liqline } = useSigner();
  const [state, setState] = useState<{ status: "idle" | "busy" | "done" | "failed"; text?: string; sig?: string }>({ status: "idle" });

  const run = async () => {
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
          sig = await liqline.pm.send.swap(market, "usdcToYes", usdcIn, minOutput(quoteSwap(account, "usdcToYes", usdcIn), 100));
        } else {
          const ata = getAssociatedTokenAddressSync(liqline.pm.yesMint(market), liqline.provider.wallet.publicKey);
          const yes = Number((await connection.getTokenAccountBalance(ata)).value.amount);
          if (!yes) throw new Error("you hold no YES shares in this market");
          sig = await liqline.pm.send.swap(market, "yesToUsdc", yes, minOutput(quoteSwap(account, "yesToUsdc", yes), 100));
        }
      } else if (action.kind === "prove_crash") sig = await liqline.recordTouch(market);
      else if (action.kind === "settle") sig = await liqline.resolve(market);
      else sig = await liqline.pm.send.claimWinnings(market);
      setState({ status: "done", text: "Confirmed", sig });
    } catch (e) {
      setState({ status: "failed", text: (e instanceof Error ? e.message : String(e)).slice(0, 200) });
    }
  };

  return (
    <div className="mt-2 rounded-lg border-2 border-ink bg-white p-3 shadow-[3px_3px_0_0_#000]">
      <p className="label">{state.status === "done" ? "Done" : "Proposed · needs your signature"}</p>
      <p className="mt-1">{action.summary}</p>
      {state.status !== "done" && (
        <button className="btn mt-2" onClick={() => void run()} disabled={!liqline || state.status === "busy"}>
          {state.status === "busy" ? "Waiting for signature…" : `${LABEL[action.kind]}: review and sign`}
        </button>
      )}
      {!liqline && <p className="mt-1 text-xs text-amber-dark">Connect a wallet or start a test wallet first.</p>}
      {state.text && <p className={`mt-1 text-xs ${state.status === "failed" ? "text-rose-dark" : ""}`}>{state.text}{state.sig && <> · <a href={explorer("tx", state.sig)} target="_blank" rel="noreferrer">view</a></>}</p>}
    </div>
  );
}
