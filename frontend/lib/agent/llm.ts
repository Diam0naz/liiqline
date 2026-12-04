import "server-only";

import Anthropic from "@anthropic-ai/sdk";
import { ApiError, GoogleGenAI, type Content, type FunctionDeclaration, type GenerateContentParameters, type GenerateContentResponse } from "@google/genai";

import { TOOLS, runTool, systemPrompt, type ToolContext } from "./tools";
import type { Provider } from "./types";

/**
 * One chat turn: the model reads data and acts through the tools until it answers in text. Ported from Rift.
 * Each provider keeps its own native history (returned to the browser and sent back next turn unchanged),
 * so Gemini's thought signatures and Claude's thinking blocks survive across turns.
 */

export const MODELS = {
  gemini: process.env.GEMINI_MODEL || "gemini-3.8-flash",
  claude: process.env.CLAUDE_MODEL || "claude-opus-5-5",
} as const;

/** Gemini models to try in order when one is overloaded (503) or rate-limited (429). */
const GEMINI_CHAIN = [MODELS.gemini, ...(process.env.GEMINI_FALLBACK_MODELS ?? "gemini-3.7-flash,gemini-3.5-flash").split(",").map((m) => m.trim()).filter(Boolean)].filter(
  (m, i, all) => all.indexOf(m) === i,
);
/** Models that just reported overload are skipped for a minute. */
const coolingUntil = new Map<string, number>();
const COOL_MS = 60_000;
const transient = (e: unknown) => e instanceof ApiError && [429, 500, 503, 504].includes(e.status);
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

async function generate(ai: GoogleGenAI, req: Omit<GenerateContentParameters, "model">, pinned: { model: string | null }): Promise<GenerateContentResponse> {
  const now = Date.now();
  const fresh = GEMINI_CHAIN.filter((m) => (coolingUntil.get(m) ?? 0) <= now);
  // Within one turn, stay on the model that answered: thought signatures belong to it.
  const chain = pinned.model ? [pinned.model] : fresh.length ? fresh : GEMINI_CHAIN;
  let last: unknown;
  for (const model of chain) {
    for (let attempt = 0; attempt < 2; attempt++) {
      try {
        const res = await ai.models.generateContent({ ...req, model });
        pinned.model = model;
        return res;
      } catch (e) {
        last = e;
        if (!transient(e)) throw e;
        await sleep(800 * (attempt + 1));
      }
    }
    coolingUntil.set(model, Date.now() + COOL_MS);
  }
  throw last;
}

/** Tool rounds per message: enough for read → analyze → propose, small enough to bound cost. */
const MAX_ROUNDS = 8;

export interface TurnResult { reply: string; history: unknown[]; model: string }

export const providerAvailable = (p: Provider) => (p === "gemini" ? !!process.env.GEMINI_API_KEY : !!process.env.ANTHROPIC_API_KEY);

export async function runTurn(provider: Provider, history: unknown[], message: string, ctx: ToolContext): Promise<TurnResult> {
  return provider === "gemini" ? runGemini(history as Content[], message, ctx) : runClaude(history as Anthropic.Beta.BetaMessageParam[], message, ctx);
}

// ---------------------------------------------------------------- Gemini

async function runGemini(history: Content[], message: string, ctx: ToolContext): Promise<TurnResult> {
  const ai = new GoogleGenAI({ apiKey: process.env.GEMINI_API_KEY });
  const declarations: FunctionDeclaration[] = TOOLS.map((t) => ({ name: t.name, description: t.description, parametersJsonSchema: t.parameters }));
  const contents: Content[] = [...history, { role: "user", parts: [{ text: message }] }];
  const pinned: { model: string | null } = { model: null };

  for (let round = 0; round < MAX_ROUNDS; round++) {
    const res = await generate(ai, { contents, config: { systemInstruction: systemPrompt(ctx.context), tools: [{ functionDeclarations: declarations }] } }, pinned);
    const used = pinned.model ?? MODELS.gemini;
    const content = res.candidates?.[0]?.content;
    if (!content) {
      const why = res.promptFeedback?.blockReason ?? res.candidates?.[0]?.finishReason ?? "no response";
      return { reply: `The model returned no answer (${why}). Try rephrasing.`, history: contents, model: used };
    }
    contents.push(content); // as returned: keeps thought signatures for the next request
    const calls = res.functionCalls ?? [];
    if (!calls.length) return { reply: res.text ?? "", history: contents, model: used };
    const results = await Promise.all(
      calls.map(async (c) => ({ functionResponse: { id: c.id, name: c.name, response: { output: await runTool(c.name ?? "", (c.args ?? {}) as Record<string, unknown>, ctx) } } })),
    );
    contents.push({ role: "user", parts: results });
  }
  return { reply: "I stopped after several steps without finishing. Ask again or narrow the question.", history: contents, model: pinned.model ?? MODELS.gemini };
}

// ---------------------------------------------------------------- Claude

async function runClaude(history: Anthropic.Beta.BetaMessageParam[], message: string, ctx: ToolContext): Promise<TurnResult> {
  const client = new Anthropic();
  const tools: Anthropic.Beta.BetaTool[] = TOOLS.map((t) => ({ name: t.name, description: t.description, input_schema: t.parameters as Anthropic.Beta.BetaTool.InputSchema, strict: true }));
  const messages: Anthropic.Beta.BetaMessageParam[] = [...history, { role: "user", content: message }];

  for (let round = 0; round < MAX_ROUNDS; round++) {
    const res = await client.beta.messages.create({
      model: MODELS.claude,
      max_tokens: 16000,
      system: systemPrompt(ctx.context),
      tools,
      messages,
      output_config: { effort: "medium" },
      // On a policy decline, the API re-runs the request on Anthropic's recommended fallback model.
      betas: ["server-side-fallback-2026-07-01"],
      fallbacks: "default",
    });
    messages.push({ role: "assistant", content: res.content }); // unchanged, thinking blocks included

    if (res.stop_reason === "refusal") return { reply: "The model declined this request. Try rephrasing it.", history: messages, model: res.model };
    if (res.stop_reason === "pause_turn") continue;
    const uses = res.content.filter((b): b is Anthropic.Beta.BetaToolUseBlock => b.type === "tool_use");
    if (res.stop_reason === "tool_use" && uses.length) {
      const results = await Promise.all(
        uses.map(async (u): Promise<Anthropic.Beta.BetaToolResultBlockParam> => ({
          type: "tool_result",
          tool_use_id: u.id,
          content: JSON.stringify(await runTool(u.name, u.input as Record<string, unknown>, ctx)),
        })),
      );
      messages.push({ role: "user", content: results }); // every result in one message
      continue;
    }
    const text = res.content.filter((b): b is Anthropic.Beta.BetaTextBlock => b.type === "text").map((b) => b.text).join("\n").trim();
    const cut = res.stop_reason === "max_tokens" ? "\n\n(Answer cut off at the length limit.)" : "";
    return { reply: text + cut, history: messages, model: res.model };
  }
  return { reply: "I stopped after several steps without finishing. Ask again or narrow the question.", history: messages, model: MODELS.claude };
}
