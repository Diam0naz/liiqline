"use client";
/**
 * The cover vault, for the connected wallet. The owner opens it with rules, deposits USDC, and can withdraw
 * everything or switch the assistant off at any time. The assistant can only buy YES in open markets, into the
 * vault, inside those rules; the program checks every rule on-chain.
 */
import { useCallback, useEffect, useState } from "react";
import { createAssociatedTokenAccountIdempotentInstruction, createTransferCheckedInstruction, getAssociatedTokenAddressSync } from "@solana/spl-token";
import { PublicKey, Transaction, type TransactionInstruction } from "@solana/web3.js";
import { assetOfFeed, type CoverVault, type Liqline } from "@liqline/markets";
import type { LiveMarket } from "@/lib/useMarkets";
import { friendlyError } from "@/lib/errors";
import { explorer } from "@/lib/config";
import { usd } from "./ShowMath";

interface Holding { m: LiveMarket; yes: number; yesAta: PublicKey }
interface State { rules: CoverVault | null; usdc: number; holdings: Holding[] }

const raw = (usdc: number) => Math.round(usdc * 1e6);
const fmt = (rawAmt: number) => usd(rawAmt / 1e6);
const date = (ts: number) => new Date(ts * 1000).toLocaleString(undefined, { dateStyle: "medium", timeStyle: "short" });

export function VaultPanel({ liqline, markets, walletUsdc, onDone }: { liqline: Liqline | null; markets: LiveMarket[]; walletUsdc: number; onDone(): void }) {
  const [agent, setAgent] = useState<PublicKey | null>(null);
  const [agentError, setAgentError] = useState<string | null>(null);
  const [state, setState] = useState<State | null>(null);
  const [busy, setBusy] = useState<string | null>(null);
  const [msg, setMsg] = useState<{ text: string; sig?: string; bad?: boolean } | null>(null);
  const [form, setForm] = useState({ perBuy: "2", perDay: "5", maxPrice: "25", days: "7", deposit: "10" });
  const [amount, setAmount] = useState("5");
  const owner = liqline?.provider.wallet.publicKey ?? null;

  useEffect(() => {
    fetch("/api/vault").then((r) => r.json()).then((b: { agent?: string; error?: string }) => {
      if (b.agent) setAgent(new PublicKey(b.agent)); else setAgentError(friendlyError(b.error ?? "The assistant isn't set up on this server."));
    }).catch((e) => setAgentError(friendlyError(e)));
  }, []);

  const load = useCallback(async () => {
    if (!liqline || !owner) return;
    const conn = liqline.provider.connection;
    const v = liqline.vaultAccounts(owner);
    const bal = async (a: PublicKey) => conn.getTokenAccountBalance(a).then((b) => Number(b.value.amount)).catch(() => 0);
    const [rules, usdc] = await Promise.all([liqline.fetchVault(owner), bal(v.usdc)]);
    const holdings = rules ? (await Promise.all(markets.map(async (m) => {
      const yesAta = liqline.vaultAccounts(owner, m.crash.market).yes!;
      return { m, yes: await bal(yesAta), yesAta };
    }))).filter((h) => h.yes > 0) : [];
    setState({ rules, usdc, holdings });
  }, [liqline, owner, markets]);
  useEffect(() => { void load().catch(() => {}); }, [load]);

  const run = async (label: string, build: () => Promise<TransactionInstruction[]>) => {
    if (!liqline) return;
    setBusy(label); setMsg(null);
    try {
      const sig = await liqline.provider.sendAndConfirm!(new Transaction().add(...(await build())), [], { commitment: "confirmed" });
      setMsg({ text: `${label}: confirmed`, sig });
      await load(); onDone();
    } catch (e) {
      console.error(e);
      setMsg({ text: `${label} failed. ${friendlyError(e)}`, bad: true });
    }
    setBusy(null);
  };

  const rulesFromForm = () => {
    const perBuy = Number(form.perBuy), perDay = Number(form.perDay), maxPrice = Number(form.maxPrice), days = Number(form.days);
    if (!(perBuy > 0 && perDay >= perBuy && maxPrice > 0 && maxPrice <= 100 && days > 0 && days <= 90)) throw new Error("Set a per-buy limit above 0, a daily limit at least as big, a price limit from 0.01% to 100%, and 1 to 90 days.");
    return { agent: agent!, maxPerBuy: raw(perBuy), maxPerDay: raw(perDay), maxPriceBps: Math.round(maxPrice * 100), expiresTs: Math.floor(Date.now() / 1000) + Math.round(days * 86_400) };
  };
  const deposit = (usdc: number) => {
    const from = getAssociatedTokenAddressSync(liqline!.usdc, owner!);
    return createTransferCheckedInstruction(from, liqline!.usdc, liqline!.vaultAccounts(owner!).usdc, owner!, raw(usdc), 6);
  };

  if (!liqline || !owner) return null;
  const r = state?.rules;
  const now = Math.floor(Date.now() / 1000), day = Math.floor(now / 86_400);
  const on = !!r && !!agent && r.agent.equals(agent) && now < r.expiresTs;
  const spent = r && r.day === day ? r.spentToday : 0;
  const set = (k: keyof typeof form) => (e: { target: { value: string } }) => setForm({ ...form, [k]: e.target.value });

  const rulesForm = (
    <div className="grid gap-3 sm:grid-cols-5">
      <label className="space-y-1"><span className="label">Most per buy (USDC)</span><input className="input w-full" inputMode="decimal" value={form.perBuy} onChange={set("perBuy")} /></label>
      <label className="space-y-1"><span className="label">Most per day (USDC)</span><input className="input w-full" inputMode="decimal" value={form.perDay} onChange={set("perDay")} /></label>
      <label className="space-y-1"><span className="label">Highest price a share (%)</span><input className="input w-full" inputMode="decimal" value={form.maxPrice} onChange={set("maxPrice")} /></label>
      <label className="space-y-1"><span className="label">For how many days</span><input className="input w-full" inputMode="numeric" value={form.days} onChange={set("days")} /></label>
      {!r && <label className="space-y-1"><span className="label">Deposit now (USDC)</span><input className="input w-full" inputMode="decimal" value={form.deposit} onChange={set("deposit")} /></label>}
    </div>
  );

  return (
    <section className="card space-y-4" aria-labelledby="vault-title">
      <h2 id="vault-title" className="text-2xl">4. Let the assistant buy cover</h2>
      <p className="text-sm text-muted">
        A cover vault holds a budget you set aside. The assistant can only buy crash cover with it, inside your limits, and the shares stay in the vault.
        It can never withdraw: only you can, at any time. Our Solana program checks every limit on every buy.
      </p>
      {agentError && <p className="text-sm text-amber-dark">{agentError}</p>}
      {!state && <p className="text-sm text-faint">Reading your vault…</p>}

      {state && !r && agent && (
        <div className="space-y-3">
          {rulesForm}
          <p className="text-xs text-muted">One signature opens the vault, sets these limits and moves the deposit in. Your wallet has {usd(walletUsdc)} USDC.</p>
          <button className="btn" disabled={!!busy} onClick={() => void run("Open the vault", async () => {
            const dep = Number(form.deposit);
            if (!(dep >= 0) || dep > walletUsdc) throw new Error("Deposit an amount from 0 up to your wallet's USDC.");
            return [await liqline.openVaultIx(owner, rulesFromForm()), ...liqline.vaultAtaIxs(owner, owner), ...(dep > 0 ? [deposit(dep)] : [])];
          })}>{busy === "Open the vault" ? "Opening…" : "Open the vault"}</button>
        </div>
      )}

      {state && r && (
        <div className="space-y-4">
          <dl className="grid gap-3 sm:grid-cols-4">
            <div><dt className="label">In the vault</dt><dd className="num mt-1 text-lg">{fmt(state.usdc)}</dd></div>
            <div><dt className="label">Assistant</dt><dd className={`mt-1 text-lg font-semibold ${on ? "text-mint-dark" : "text-muted"}`}>{on ? "On" : "Off"}</dd><dd className="text-xs text-muted">{on ? `until ${date(r.expiresTs)}` : r.agent.equals(PublicKey.default) ? "switched off" : now >= r.expiresTs ? "permission ended" : "a different key"}</dd></div>
            <div><dt className="label">Spent today</dt><dd className="num mt-1 text-lg">{fmt(spent)} <span className="text-sm text-muted">of {fmt(r.maxPerDay)}</span></dd></div>
            <div><dt className="label">Limits</dt><dd className="mt-1 text-sm">{fmt(r.maxPerBuy)} a buy · at most {(r.maxPriceBps / 100).toFixed(1)}% a share</dd></div>
          </dl>

          <div className="flex flex-wrap items-end gap-2">
            <label className="space-y-1"><span className="label">Amount (USDC)</span><input className="input w-32" inputMode="decimal" value={amount} onChange={(e) => setAmount(e.target.value)} /></label>
            <button className="btn-ghost" disabled={!!busy} onClick={() => void run("Deposit", async () => {
              const a = Number(amount);
              if (!(a > 0 && a <= walletUsdc)) throw new Error("Deposit an amount above 0, up to your wallet's USDC.");
              return [...liqline.vaultAtaIxs(owner, owner), deposit(a)];
            })}>Deposit</button>
            <button className="btn-ghost" disabled={!!busy || state.usdc === 0} onClick={() => void run("Withdraw", async () => {
              const a = Number(amount);
              if (!(a > 0)) throw new Error("Enter an amount above 0.");
              const to = getAssociatedTokenAddressSync(liqline.usdc, owner);
              return [createAssociatedTokenAccountIdempotentInstruction(owner, to, owner, liqline.usdc), await liqline.vaultWithdrawIx(owner, liqline.vaultAccounts(owner).usdc, to, Math.min(raw(a), state.usdc))];
            })}>Withdraw</button>
            <button className="btn-ghost" disabled={!!busy || state.usdc === 0} onClick={() => void run("Withdraw all", async () => {
              const to = getAssociatedTokenAddressSync(liqline.usdc, owner);
              return [createAssociatedTokenAccountIdempotentInstruction(owner, to, owner, liqline.usdc), await liqline.vaultWithdrawIx(owner, liqline.vaultAccounts(owner).usdc, to, 0)];
            })}>Withdraw all</button>
            {on && <button className="btn bg-rose" disabled={!!busy} onClick={() => void run("Stop the assistant", async () => [await liqline.stopAgentIx(owner)])}>Stop the assistant</button>}
          </div>

          {state.holdings.length > 0 && (
            <div className="space-y-2">
              <h3 className="font-semibold">Cover in the vault</h3>
              {state.holdings.map(({ m, yes, yesAta }) => {
                const won = m.account.resolved && m.account.winningSide === 1, lost = m.account.resolved && m.account.winningSide !== 1;
                return (
                  <div key={m.crash.market.toBase58()} className="flex flex-wrap items-center justify-between gap-2 rounded-lg border-2 border-ink p-3 text-sm">
                    <span>{(yes / 1e6).toFixed(2)} YES · {assetOfFeed(m.crash.feed).symbol} to {usd(m.crash.strike)} · {won ? "settled YES" : lost ? "settled NO: pays nothing" : m.crash.touched ? "crash proven: YES will win" : "open"}</span>
                    <span className="flex gap-2">
                      {won && <button className="btn" disabled={!!busy} onClick={() => void run("Claim into the vault", async () => [await liqline.vaultClaimIx(owner, m.crash.market, yes)])}>Claim {usd(yes / 1e6)} into the vault</button>}
                      {!lost && <button className="btn-ghost" disabled={!!busy} onClick={() => void run("Move shares to my wallet", async () => {
                        const to = getAssociatedTokenAddressSync(m.yesMint, owner);
                        return [createAssociatedTokenAccountIdempotentInstruction(owner, to, owner, m.yesMint), await liqline.vaultWithdrawIx(owner, yesAta, to, 0)];
                      })}>Move to my wallet</button>}
                    </span>
                  </div>
                );
              })}
            </div>
          )}

          <details className="space-y-3">
            <summary className="cursor-pointer text-sm font-semibold">{on ? "Change the limits" : "Turn the assistant on"}</summary>
            {rulesForm}
            <button className="btn" disabled={!!busy || !agent} onClick={() => void run(on ? "Change the limits" : "Turn the assistant on", async () => [await liqline.setRulesIx(owner, rulesFromForm())])}>{on ? "Save the limits" : "Turn on with these limits"}</button>
          </details>
          <p className="text-xs text-faint">Vault <a href={explorer("account", liqline.vaultAccounts(owner).vault.toBase58())} target="_blank" rel="noreferrer">{liqline.vaultAccounts(owner).vault.toBase58().slice(0, 8)}…</a> · assistant key {agent ? `${agent.toBase58().slice(0, 8)}…` : "not set"}. Ask the assistant to buy cover and it uses this vault.</p>
        </div>
      )}

      {msg && <p className={`text-sm ${msg.bad ? "text-rose-dark" : ""}`} role="status">{msg.text}{msg.sig && <> · <a href={explorer("tx", msg.sig)} target="_blank" rel="noreferrer">view</a></>}</p>}
    </section>
  );
}
