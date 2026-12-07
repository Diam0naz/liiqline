/**
 * RPC failover: send each request to the best provider available for it.
 *
 * Providers are tried in order. One that answers 429, 403, 5xx or fails to connect is skipped for a while
 * (30 minutes if it says its credits are used up, a minute otherwise). One that refuses a method, as Alchemy's
 * free tier refuses getProgramAccounts, is skipped for that method only. If every provider is cooling down,
 * all are tried anyway rather than failing outright.
 */
import { Connection, type ConnectionConfig } from "@solana/web3.js";
import type { Cluster } from "./index";
import { hideKeys } from "./pure";

export interface RpcEndpoint { name: string; url: string }

const PUBLIC: Record<Cluster, string> = { devnet: "https://api.devnet.solana.com", "mainnet-beta": "https://api.mainnet-beta.solana.com" };

/**
 * Every provider the settings allow, best first: Helius and Alchemy built from their keys (they answer fastest),
 * then any URL given outright, then the cluster's public RPC. Duplicates are dropped.
 */
export function rpcEndpoints(env: Record<string, string | undefined>, cluster: Cluster): RpcEndpoint[] {
  const net = cluster === "devnet" ? "devnet" : "mainnet";
  const list: RpcEndpoint[] = [];
  if (env.HELIUS_API_KEY) list.push({ name: "Helius", url: `https://${net}.helius-rpc.com/?api-key=${env.HELIUS_API_KEY}` });
  if (env.ALCHEMY_API_KEY) list.push({ name: "Alchemy", url: `https://solana-${net}.g.alchemy.com/v2/${env.ALCHEMY_API_KEY}` });
  for (const [name, url] of [["KEEPER_RPC_URL", env.KEEPER_RPC_URL], ["NEXT_PUBLIC_RPC_URL", env.NEXT_PUBLIC_RPC_URL]] as const) {
    if (url) list.push({ name, url });
  }
  list.push({ name: "public", url: PUBLIC[cluster] });
  return list.filter((e, i) => list.findIndex((x) => x.url === e.url) === i);
}

const OUT_OF_CREDITS = /max usage|quota|credits|exceeded your/i;
const REFUSED_METHOD = /not available on the free tier|method not (found|supported)|not supported|is disabled|-32601/i;
const COOL_CREDITS_MS = 30 * 60_000, COOL_MS = 60_000, COOL_NETWORK_MS = 30_000, REFUSED_MS = 60 * 60_000;

/** The JSON-RPC method names in a request body (one call or a batch). */
function methodsOf(body: unknown): string[] {
  if (typeof body !== "string") return [];
  try {
    const j = JSON.parse(body) as { method?: string } | { method?: string }[];
    return (Array.isArray(j) ? j : [j]).map((c) => c.method).filter((m): m is string => !!m);
  } catch { return []; }
}

/** A copy of a response whose body has already been read. */
const again = (res: Response, text: string) => {
  const headers = new Headers(res.headers);
  headers.delete("content-encoding"); headers.delete("content-length");
  return new Response(text, { status: res.status, statusText: res.statusText, headers });
};

export interface Failover {
  fetch: (input: RequestInfo | URL, init?: RequestInit) => Promise<Response>;
  /** Which provider answered last, and which are cooling down: for logs and the monitor. Never includes keys. */
  status(): { last: string | null; cooling: { name: string; seconds: number }[]; refused: { name: string; method: string }[] };
}

export function failoverFetch(endpoints: RpcEndpoint[], log?: (event: string, detail: Record<string, unknown>) => void): Failover {
  if (!endpoints.length) throw new Error("no RPC endpoints");
  const coolUntil = new Map<string, number>();
  const refused = new Map<string, number>(); // `${url} ${method}` -> until
  let last: string | null = null;
  const cool = (e: RpcEndpoint, ms: number, why: string) => {
    coolUntil.set(e.url, Date.now() + ms);
    log?.("rpc-skip", { provider: e.name, seconds: ms / 1000, why: hideKeys(why).slice(0, 120) });
  };

  const fetchFn = async (_input: RequestInfo | URL, init?: RequestInit): Promise<Response> => {
    const methods = methodsOf(init?.body);
    const now = Date.now();
    const usable = endpoints.filter((e) => (coolUntil.get(e.url) ?? 0) <= now && !methods.some((m) => (refused.get(`${e.url} ${m}`) ?? 0) > now));
    const order = usable.length ? usable : endpoints.filter((e) => !methods.some((m) => (refused.get(`${e.url} ${m}`) ?? 0) > now));
    let failure: Response | Error = new Error("no RPC provider accepted this request");
    for (const e of order.length ? order : endpoints) {
      let res: Response;
      try {
        res = await fetch(e.url, init);
      } catch (err) {
        cool(e, COOL_NETWORK_MS, err instanceof Error ? err.message : String(err));
        failure = err instanceof Error ? new Error(hideKeys(err.message)) : new Error("network error");
        continue;
      }
      if (res.status === 429 || res.status === 403 || res.status >= 500) {
        const text = await res.text().catch(() => "");
        cool(e, OUT_OF_CREDITS.test(text) ? COOL_CREDITS_MS : COOL_MS, `${res.status} ${text}`);
        failure = again(res, text);
        continue;
      }
      // A refused method comes back as a JSON-RPC error (Alchemy: HTTP 400). Only look at small error bodies.
      if (methods.length && (res.status === 400 || res.ok) && Number(res.headers.get("content-length") ?? 0) < 2000) {
        const text = await res.text();
        if (text.length < 2000 && text.includes('"error"') && REFUSED_METHOD.test(text)) {
          for (const m of methods) refused.set(`${e.url} ${m}`, Date.now() + REFUSED_MS);
          log?.("rpc-refused", { provider: e.name, methods });
          failure = again(res, text);
          continue;
        }
        last = e.name;
        return again(res, text);
      }
      last = e.name;
      return res;
    }
    if (failure instanceof Response) return failure;
    throw failure;
  };

  return {
    fetch: fetchFn,
    status: () => {
      const now = Date.now();
      return {
        last,
        cooling: endpoints.filter((e) => (coolUntil.get(e.url) ?? 0) > now).map((e) => ({ name: e.name, seconds: Math.round(((coolUntil.get(e.url) ?? 0) - now) / 1000) })),
        refused: [...refused].filter(([, until]) => until > now).map(([k]) => ({ name: endpoints.find((e) => k.startsWith(`${e.url} `))?.name ?? "?", method: k.split(" ").pop()! })),
      };
    },
  };
}

/** A Connection that sends every request through failover. Its websocket uses the first provider's address. */
export function failoverConnection(endpoints: RpcEndpoint[], config: ConnectionConfig = {}, log?: (event: string, detail: Record<string, unknown>) => void): { conn: Connection; failover: Failover } {
  const failover = failoverFetch(endpoints, log);
  const conn = new Connection(endpoints[0]!.url, { commitment: "confirmed", ...config, fetch: failover.fetch as ConnectionConfig["fetch"] });
  return { conn, failover };
}
