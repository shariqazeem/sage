import { NextResponse, type NextRequest } from "next/server";

import { getSessionAddress } from "@/lib/auth/session";
import { getCampaign } from "@/lib/db/campaigns";
import { keepSignature, noteAttempt, readHandoff } from "@/lib/db/solana-sign-handoffs";
import { short } from "@/lib/format";
import { decodeDbcPool, solanaReader, verifySolanaSignature } from "@/lib/verify/solana";
import { isSolanaAddress, launchClaimMessage } from "@/lib/verify/solana-claim";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

const NO_STORE = { "cache-control": "no-store" };
const no = (status: number, error: string) => NextResponse.json({ error }, { status, headers: NO_STORE });
const GONE = "This link has expired. Go back to the test page and make a new one.";

/**
 * A LAUNCH SIGNED IN THE WALLET'S OWN APP (3 Dec 2026), `db/solana-sign-handoffs.ts`.
 *
 * GET: what the wallet's app shows and signs (the pool, the wallet Sage pays, the message), and whether it is signed.
 * The signature itself goes back only to the session the link names as the one Sage pays: that is the page that
 * made the link, collecting it.
 */
export async function GET(_req: NextRequest, ctx: { params: Promise<{ token: string }> }) {
  const { token } = await ctx.params;
  const h = readHandoff(token);
  if (!h) return no(404, GONE);
  const viewer = await getSessionAddress();
  const own = !!viewer && viewer.toLowerCase() === h.payee;
  return NextResponse.json(
    {
      pool: h.pool,
      payee: h.payee,
      test: getCampaign(h.campaignId)?.title ?? null,
      message: launchClaimMessage(h.pool, h.payee, h.campaignId),
      expiresAt: h.expiresAt,
      signed: !!h.signature,
      ...(own && h.signature ? { wallet: h.wallet, signature: h.signature } : {}),
    },
    { headers: NO_STORE },
  );
}

/** The pool's creator as Solana has it, or null when it cannot be read (or the address is not a pool): best effort. */
async function creatorOf(pool: string): Promise<string | null> {
  try {
    const acc = await solanaReader().account(pool);
    return acc ? (decodeDbcPool(pool, acc.owner, acc.data)?.creator ?? null) : null;
  } catch {
    return null;
  }
}

/**
 * POST `{ wallet, signature }`: the wallet's app hands back its signature. It is checked against the link's message
 * before it is kept. When the pool can be read and another wallet created it, the person is told here, while they
 * are still in their wallet and can switch accounts; the answer's own check stays the gate either way.
 */
export async function POST(req: NextRequest, ctx: { params: Promise<{ token: string }> }) {
  const { token } = await ctx.params;
  const h = noteAttempt(token);
  if (h === "gone") return no(404, GONE);
  if (h === "spent") return no(429, "This link has taken too many tries. Go back to the test page and make a new one.");

  const body = (await req.json().catch(() => ({}))) as { wallet?: unknown; signature?: unknown };
  const wallet = typeof body.wallet === "string" ? body.wallet.trim() : "";
  const signature = typeof body.signature === "string" ? body.signature.trim() : "";
  if (!isSolanaAddress(wallet) || !/^[1-9A-HJ-NP-Za-km-z]{60,100}$/.test(signature)) return no(400, "Your wallet didn't return a signature. Try again.");
  if (wallet === h.pool) {
    // a pool can never sign: the address given as the launch was the launcher's own wallet
    return no(400, "That's your wallet's address, not your launch's. Go back to the test page, paste your launch's page link or its pool address, and make a new link.");
  }
  if (!verifySolanaSignature(launchClaimMessage(h.pool, h.payee, h.campaignId), signature, wallet)) {
    return no(400, "That signature doesn't match the message. Sign again.");
  }
  const creator = await creatorOf(h.pool);
  if (creator && creator !== wallet) {
    return no(409, `This account didn't launch that token. Switch to the account that did (${short(creator)}) and sign again.`);
  }
  if (!keepSignature(token, wallet, signature)) return no(404, GONE);
  return NextResponse.json({ ok: true, wallet }, { headers: NO_STORE });
}
