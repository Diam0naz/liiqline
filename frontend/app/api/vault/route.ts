/** The assistant's public address, so a vault owner can name it in their rules. Its key never leaves the server. */
import { NextResponse } from "next/server";
import { agentKeypair } from "@/lib/vault";

export const dynamic = "force-dynamic";

export function GET() {
  const k = agentKeypair();
  return k ? NextResponse.json({ agent: k.publicKey.toBase58() }) : NextResponse.json({ error: "The assistant has no key on this server." }, { status: 503 });
}
