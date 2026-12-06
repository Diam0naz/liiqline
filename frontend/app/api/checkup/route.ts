/** Position checkup for any wallet address: no wallet connection, nothing signed. */
import { NextResponse } from "next/server";
import { checkup } from "@/lib/checkup";

export const dynamic = "force-dynamic";

export async function GET(req: Request) {
  const wallet = (new URL(req.url).searchParams.get("wallet") ?? "").trim();
  if (!/^[1-9A-HJ-NP-Za-km-z]{32,44}$/.test(wallet)) return NextResponse.json({ error: "That isn’t a Solana wallet address. Check it and try again." }, { status: 400 });
  try {
    return NextResponse.json(await checkup(wallet), { headers: { "Cache-Control": "private, max-age=15" } });
  } catch (e) {
    return NextResponse.json({ error: e instanceof Error ? e.message : "The checkup failed" }, { status: 502 });
  }
}
