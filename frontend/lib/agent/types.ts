/** Shared by the assistant's server route and the chat panel in the browser. Ported from Rift. */
import type { Side } from "@liqline/core";
import type { PerpAsset } from "@liqline/data";

export type Provider = "gemini" | "claude";

/** Things the assistant can ask the browser to do. Each one is a button the user presses. */
export type ActionKind = "buy_cover" | "cash_out" | "prove_crash" | "settle" | "claim";

/** One transaction the assistant proposed. Nothing runs until the user presses the button and signs. */
export interface AgentAction {
  id: string;
  kind: ActionKind;
  market: string;
  /** Buy only: how many YES shares. */
  shares?: number;
  /** Prove only: the Pyth feed the market settles on (hex), so the browser proves with the right price account. */
  feed?: string;
  summary: string;
}

/** Page moves and form fills the browser does by itself: they spend nothing. */
export type AgentUiStep =
  | { type: "navigate"; page: Page; section?: Section; asset?: PerpAsset }
  | { type: "set_position"; position: PositionShape }
  /** A buy the assistant already made through the person's cover vault (the server signed it with the assistant's key). */
  | { type: "vault_receipt"; summary: string; signature: string };

export type Page = "/" | "/app" | "/monitor" | "/analytics" | "/proof" | "/privacy";
export type Section = "position" | "risk" | "cover" | "vault";

export interface PositionShape { asset?: PerpAsset; side: Side; size: number; entry: number; collateral: number; margin: number }

/** What the browser tells the assistant about the person, so it can answer about them. All public or typed in. */
export interface ChatContext {
  page: string;
  /** Public wallet address, if a wallet or test wallet is active. */
  wallet?: string;
  walletKind?: "wallet" | "test";
  /** Set only when the person let the assistant trade for their test wallet: its spending limits, in USDC. */
  autoTrade?: { maxPerTrade: number; leftToday: number };
  /** A signed, unsent memo transaction proving the wallet lets the assistant buy through its cover vault (24 hours). */
  vaultSession?: string;
  /** The perp asset the app page is on: SOL, BTC or ETH. */
  asset?: PerpAsset;
  /** The position entered on the app page, if any. */
  position?: PositionShape & { source: string; venueLiquidationPrice?: number };
}

export interface ChatRequest {
  provider: Provider;
  context: ChatContext;
  /** The provider's own history from earlier turns, sent back unchanged. */
  history?: unknown[];
  message: string;
}

export interface ChatResponse {
  provider: Provider;
  model: string;
  reply: string;
  history: unknown[];
  actions: AgentAction[];
  ui: AgentUiStep[];
}

export interface AgentConfig {
  providers: Record<Provider, { available: boolean; model: string }>;
}
