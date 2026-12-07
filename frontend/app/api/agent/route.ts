/** The assistant. Ported from Rift's agent route, without the vault, fees or autopilot: it only proposes. */
import { PERP_ASSETS } from "@liqline/data";
import Anthropic from "@anthropic-ai/sdk";
import { ApiError as GeminiApiError } from "@google/genai";
import { NextResponse } from "next/server";
import { PublicKey } from "@solana/web3.js";

import { MODELS, providerAvailable, runTurn } from "@/lib/agent/llm";
import type { AgentAction, AgentConfig, AgentUiStep, ChatRequest, ChatResponse } from "@/lib/agent/types";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";
export const maxDuration = 120;

const MAX_MESSAGE = 2000;
const MAX_BODY = 400_000;
const PER_10_MIN = { gemini: 30, claude: 10 } as const;

/** Fixed-window limiter per key, in memory (one server process). Returns seconds to wait, or 0. From Rift. */
const windows = new Map<string, { start: number; count: number }>();
function rateLimit(key: string, max: number, windowSec: number): number {
  const now = Date.now() / 1000;
  const w = windows.get(key);
  if (!w || now - w.start >= windowSec) {
    windows.set(key, { start: now, count: 1 });
    if (windows.size > 10_000) for (const [k, v] of windows) if (now - v.start >= windowSec) windows.delete(k);
    return 0;
  }
  if (w.count >= max) return Math.ceil(windowSec - (now - w.start));
  w.count++;
  return 0;
}

const fail = (status: number, error: string) => NextResponse.json({ error }, { status });

/** Which models this server offers. */
export async function GET() {
  const config: AgentConfig = {
    providers: {
      gemini: { available: providerAvailable("gemini"), model: MODELS.gemini },
      claude: { available: providerAvailable("claude"), model: MODELS.claude },
    },
  };
  return NextResponse.json(config);
}

export async function POST(req: Request) {
  let body: ChatRequest;
  try {
    const raw = await req.text();
    if (raw.length > MAX_BODY) return fail(413, "This conversation is too long. Start a new chat.");
    body = JSON.parse(raw) as ChatRequest;
  } catch {
    return fail(400, "Invalid request.");
  }
  const { provider, message, context } = body;
  if (provider !== "gemini" && provider !== "claude") return fail(400, "Unknown model.");
  if (typeof message !== "string" || !message.trim() || message.length > MAX_MESSAGE) return fail(400, `Messages must be 1-${MAX_MESSAGE} characters.`);
  if (body.history !== undefined && !Array.isArray(body.history)) return fail(400, "Bad history.");
  if (!context || typeof context.page !== "string") return fail(400, "Missing context.");
  if (context.autoTrade !== undefined) {
    const t = context.autoTrade;
    if (context.walletKind !== "test" || !t || !(t.maxPerTrade >= 0 && t.maxPerTrade <= 1000) || !(t.leftToday >= 0 && t.leftToday <= 10000)) return fail(400, "Auto-trading is only for test wallets, with limits.");
  }
  if (context.asset !== undefined && !(PERP_ASSETS as readonly string[]).includes(context.asset)) return fail(400, "Bad asset.");
  if (context.position?.asset !== undefined && !(PERP_ASSETS as readonly string[]).includes(context.position.asset)) return fail(400, "Bad position asset.");
  if (context.wallet) {
    try { new PublicKey(context.wallet); } catch { return fail(400, "Bad wallet address."); }
  }
  if (context.vaultSession !== undefined && (typeof context.vaultSession !== "string" || context.vaultSession.length > 1000 || !context.wallet)) return fail(400, "Bad vault permission.");
  if (!providerAvailable(provider)) return fail(503, `The ${provider === "claude" ? "Claude" : "Gemini"} model isn't set up on this server.`);

  const ip = req.headers.get("x-forwarded-for")?.split(",")[0]?.trim() || "local";
  const wait = rateLimit(`${provider}:${ip}`, PER_10_MIN[provider], 600);
  if (wait) return fail(429, `Too many messages. Try again in ${Math.ceil(wait / 60)} min.`);

  const actions: AgentAction[] = [];
  const ui: AgentUiStep[] = [];
  try {
    const turn = await runTurn(provider, body.history ?? [], message, { context, actions, ui, cache: {} });
    const res: ChatResponse = { provider, model: turn.model, reply: turn.reply, history: turn.history, actions, ui };
    return NextResponse.json(res);
  } catch (e) {
    console.error("assistant turn failed", e instanceof Error ? e.message : e);
    let reason = "The model request failed. Try again.";
    if (e instanceof Anthropic.RateLimitError) reason = "Claude is rate-limited right now. Try again shortly.";
    else if (e instanceof Anthropic.AuthenticationError) reason = "The server's Claude API key was rejected.";
    else if (e instanceof Anthropic.APIError) reason = `Claude returned an error (${e.status ?? "network"}).`;
    else if (e instanceof GeminiApiError) reason = e.status === 429 || e.status === 503 ? "Gemini is overloaded right now. Try again in a minute." : `Gemini returned an error (${e.status}).`;
    return fail(502, reason);
  }
}
