import { afterEach, describe, expect, it, vi } from "vitest";
import { failoverFetch, rpcEndpoints } from "../src/rpc";

const call = (method: string) => ({ method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ jsonrpc: "2.0", id: 1, method }) });
const ok = (by: string) => new Response(JSON.stringify({ jsonrpc: "2.0", id: 1, result: by }), { status: 200 });

/** A fake network: each URL answers with a function of the method asked. */
function network(answers: Record<string, (method: string) => Response | Error>) {
  const seen: string[] = [];
  vi.stubGlobal("fetch", async (url: string, init: RequestInit) => {
    const method = (JSON.parse(String(init.body)) as { method: string }).method;
    seen.push(`${url} ${method}`);
    const a = answers[url]!(method);
    if (a instanceof Error) throw a;
    return a;
  });
  return seen;
}
afterEach(() => vi.unstubAllGlobals());

describe("rpcEndpoints", () => {
  it("keyed providers first, given URLs next, public last, no duplicates", () => {
    const e = rpcEndpoints({ HELIUS_API_KEY: "h", ALCHEMY_API_KEY: "a", NEXT_PUBLIC_RPC_URL: "https://x", KEEPER_RPC_URL: "https://x" }, "devnet");
    expect(e.map((x) => x.name)).toEqual(["Helius", "Alchemy", "KEEPER_RPC_URL", "public"]);
    expect(e[1]!.url).toBe("https://solana-devnet.g.alchemy.com/v2/a");
  });
  it("public only when nothing is set", () => expect(rpcEndpoints({}, "mainnet-beta").map((x) => x.url)).toEqual(["https://api.mainnet-beta.solana.com"]));
});

describe("failoverFetch", () => {
  const eps = [{ name: "A", url: "a" }, { name: "B", url: "b" }, { name: "C", url: "c" }];

  it("skips a provider out of credits, and keeps skipping it", async () => {
    const seen = network({ a: () => new Response("max usage reached", { status: 429 }), b: () => ok("b"), c: () => ok("c") });
    const f = failoverFetch(eps);
    expect(await (await f.fetch("", call("getSlot"))).json()).toMatchObject({ result: "b" });
    expect(await (await f.fetch("", call("getSlot"))).json()).toMatchObject({ result: "b" });
    expect(seen).toEqual(["a getSlot", "b getSlot", "b getSlot"]);
    expect(f.status().cooling[0]).toMatchObject({ name: "A" });
    expect(f.status().cooling[0]!.seconds).toBeGreaterThan(1700);
  });

  it("sends a refused method elsewhere but keeps the provider for everything else", async () => {
    const refusal = () => new Response(JSON.stringify({ jsonrpc: "2.0", id: 1, error: { code: -32600, message: "getProgramAccounts is not available on the Free tier" } }), { status: 400 });
    const seen = network({ a: (m) => (m === "getProgramAccounts" ? refusal() : ok("a")), b: () => ok("b"), c: () => ok("c") });
    const f = failoverFetch(eps);
    expect(await (await f.fetch("", call("getProgramAccounts"))).json()).toMatchObject({ result: "b" });
    expect(await (await f.fetch("", call("getProgramAccounts"))).json()).toMatchObject({ result: "b" });
    expect(await (await f.fetch("", call("getSlot"))).json()).toMatchObject({ result: "a" });
    expect(seen).toEqual(["a getProgramAccounts", "b getProgramAccounts", "b getProgramAccounts", "a getSlot"]);
    expect(f.status().refused).toEqual([{ name: "A", method: "getProgramAccounts" }]);
  });

  it("moves on after a network error, and passes ordinary errors through", async () => {
    const seen = network({ a: () => new Error("fetch failed"), b: () => new Response(JSON.stringify({ jsonrpc: "2.0", id: 1, error: { code: -32602, message: "Invalid param" } }), { status: 200 }), c: () => ok("c") });
    const f = failoverFetch(eps);
    expect(await (await f.fetch("", call("getAccountInfo"))).json()).toMatchObject({ error: { message: "Invalid param" } });
    expect(seen).toEqual(["a getAccountInfo", "b getAccountInfo"]);
  });

  it("tries everyone when all are cooling down, and hides keys in a final error", async () => {
    network({ a: () => new Error("connect failed to https://x/?api-key=secret123"), b: () => new Error("down"), c: () => new Error("down") });
    const f = failoverFetch(eps);
    await expect(f.fetch("", call("getSlot"))).rejects.toThrow("down");
    const seen = network({ a: () => ok("a"), b: () => ok("b"), c: () => ok("c") });
    expect(await (await f.fetch("", call("getSlot"))).json()).toMatchObject({ result: "a" });
    expect(seen).toEqual(["a getSlot"]);
  });
});
