import { NextResponse, type NextRequest } from "next/server";

import { getSessionAddress } from "@/lib/auth/session";
import { getCampaign, getMissionByHash } from "@/lib/db/campaigns";
import { createHandoff } from "@/lib/db/solana-sign-handoffs";
import { addressIn, isSolanaAddress } from "@/lib/verify/solana-claim";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

const no = (status: number, error: string) => NextResponse.json({ error }, { status, headers: { "cache-control": "no-store" } });

/**
 * POST /api/t/<campaign id>/launch-sign, body `{ mission, pool }`: a link for signing the launch claim in the wallet's
 * own app (`db/solana-sign-handoffs.ts`). Only the signed-in person makes one, and it names THEIR wallet as the one
 * Sage pays, exactly as the page's own signing step would. Returns the link's path; the page adds its own origin.
 */
export async function POST(req: NextRequest, ctx: { params: Promise<{ id: string }> }) {
  const { id } = await ctx.params;
  const campaign = getCampaign(id);
  if (!campaign || campaign.settlementRail === "starknet") return no(404, "This test isn't here.");
  if (campaign.status !== "live") return no(409, "This test isn't taking answers now.");
  const payee = await getSessionAddress();
  if (!payee) return no(401, "Sign in first: the message names the wallet Sage pays.");

  const body = (await req.json().catch(() => ({}))) as { mission?: unknown; pool?: unknown };
  const pasted = typeof body.pool === "string" ? body.pool.slice(0, 300) : "";
  const pool = addressIn(pasted) ?? pasted.trim();
  if (!isSolanaAddress(pool)) return no(400, "That isn't a launch's link or a Solana address.");
  const mission = typeof body.mission === "string" ? getMissionByHash(campaign.id, body.mission) : null;
  if (!mission || mission.status !== "active" || (mission.verificationContract as { kind?: unknown } | null)?.kind !== "solana_launch") {
    return no(404, "This test doesn't ask for a launch.");
  }

  const { token, expiresAt } = createHandoff({ campaignId: campaign.id, missionIdHash: mission.missionIdHash, payee, pool });
  return NextResponse.json({ token, path: `/sign/${token}`, expiresAt }, { headers: { "cache-control": "no-store" } });
}
