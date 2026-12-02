import { NextResponse, type NextRequest } from "next/server";

import { createDirectCampaign, directCampaignSchema } from "@/lib/launch/direct-campaign";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

/**
 * POST /api/admin/direct: THE OPERATOR WRITES A JOB FOR A FOUNDER (2 Dec 2026). Body `{ founder, spec }`: an
 * Ethereum-style wallet and the same direct-campaign spec `POST /api/campaigns/direct` takes from a signed-in
 * founder. It compiles the same way (deterministic, no model) and leaves a ready job with its approved plan,
 * owned by that wallet. Nothing is funded and nothing moves: the founder opens the plan signed in as that wallet
 * and funds it from their own. Used for jobs whose proof the composer cannot write (the first: launches on the
 * founder's own Solana launchpad, `scripts/scrip-launch-job.mjs`). Gated on SAGE_ADMIN_SECRET: 404 without it.
 */
function authorized(req: NextRequest): boolean {
  const secret = process.env.SAGE_ADMIN_SECRET?.trim();
  if (!secret) return false;
  const header = req.headers.get("x-sage-admin-secret")?.trim();
  return !!header && header === secret;
}

export async function POST(req: NextRequest): Promise<NextResponse> {
  if (!authorized(req)) return NextResponse.json({ error: "not found" }, { status: 404 });
  let body: { founder?: unknown; spec?: unknown };
  try {
    body = (await req.json()) as { founder?: unknown; spec?: unknown };
  } catch {
    return NextResponse.json({ ok: false, error: "Invalid JSON body." }, { status: 400 });
  }
  const founder = typeof body.founder === "string" ? body.founder.trim() : "";
  if (!/^0x[0-9a-fA-F]{40}$/.test(founder)) {
    return NextResponse.json({ ok: false, error: "founder: an Ethereum-style wallet (0x and 40 characters)." }, { status: 400 });
  }
  const parsed = directCampaignSchema.safeParse(body.spec);
  if (!parsed.success) {
    const first = parsed.error.issues[0];
    return NextResponse.json({ ok: false, error: `Invalid spec at ${first.path.join(".") || "(root)"}: ${first.message}` }, { status: 400 });
  }
  if (parsed.data.currency && parsed.data.currency.trim().toUpperCase() !== "USD") {
    return NextResponse.json({ ok: false, error: "An operator-written job is priced in USD." }, { status: 400 });
  }
  const result = createDirectCampaign(parsed.data, founder.toLowerCase(), null);
  if (!result.ok) return NextResponse.json({ ok: false, error: result.error }, { status: 422 });
  return NextResponse.json({ ok: true, jobId: result.jobId, publicCampaignId: result.publicCampaignId, planUrl: result.planUrl });
}
