import { NextResponse, type NextRequest } from "next/server";
import { getSessionAddress } from "@/lib/auth/session";
import { getStarknetSessionAddress } from "@/lib/auth/starknet-session";
import { claimUrl } from "@/lib/starknet/claim-link";
import { siteUrl } from "@/lib/site";
import {
  getCampaign,
  getDecisionBySubmission,
  getWalletSubmission,
  getWalletMissionSubmission,
  getMissionByHash,
  listCampaignEvents,
} from "@/lib/db/campaigns";
import { briefFromRow, observationFromRow } from "@/lib/deputy/decisions";
import { OBS_MAX_ATTEMPTS } from "@/lib/deputy/observation-verify";
import { observationCoaching, observationCriteriaCoaching } from "@/lib/deputy/reason-copy";
import { RETRY_RESERVATION_MINUTES } from "@/lib/campaigns/slot-reservation";
import { autopayForSubmission } from "@/lib/campaigns/own-autopay";
import { urlLaneRetry } from "@/lib/campaigns/retry-coaching";
import { finalizationFor } from "@/lib/deputy/finalization-db";
import type { CampaignVisibility, Submission } from "@/lib/db/schema";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

/**
 * PASSED, AND WHEN IT PAYS (3 Dec 2026). An approved answer waits only for the open window's watch
 * (finalization.ts), so its tester is told it passed and about when the money goes, instead of reading
 * "checking" for half an hour. `paysAt` null: the window is over (or a founder released it) and the sweep
 * pays it next. A matured answer the watch would revoke says nothing here: the sweep decides it in minutes.
 */
function approvalOf(sub: Submission, visibility: CampaignVisibility): { paysAt: number | null } | null {
  if (sub.status !== "approved") return null;
  const fin = finalizationFor(sub, visibility, Math.floor(Date.now() / 1000));
  if (fin.state === "waiting") return { paysAt: fin.finalizesAt };
  // revoked, or back with the builder (tied to another answer on this job): no payment time to promise
  return fin.state === "revoke" || fin.state === "hold" ? null : { paysAt: null };
}

/** The latest autonomous outcome for one submission (events are newest-first). */
export async function GET(
  req: NextRequest,
  ctx: { params: Promise<{ id: string }> },
) {
  const { id } = await ctx.params;
  /**
   * THE CAMPAIGN DECIDES WHICH SESSION COUNTS — the same rule the submit route applies.
   *
   * This read the EVM session unconditionally, so a Starknet recipient who had just submitted got
   * `authed: false` and their own work back as null: invisible to the only person entitled to see
   * it, on a board that would then offer to let them submit it again. The campaign has to be
   * loaded first, because it is what says which wallet is the one being paid.
   */
  const campaign = getCampaign(id);
  if (!campaign) {
    return NextResponse.json({ error: "Campaign not found." }, { status: 404 });
  }
  const wallet =
    campaign.settlementRail === "starknet"
      ? await getStarknetSessionAddress()
      : await getSessionAddress();
  if (!wallet) return NextResponse.json({ submission: null, authed: false });
  // V2: a wallet's submission is scoped to a mission (?mission=<missionIdHash>). Without it,
  // the campaign-level (V1) submission is returned — backward compatible.
  const mission = req.nextUrl.searchParams.get("mission");
  const sub = mission ? getWalletMissionSubmission(mission, wallet) : getWalletSubmission(id, wallet);
  if (!sub) return NextResponse.json({ authed: true, submission: null });
  // the mission's PUBLIC criteria — already on the card this tester is reading, so naming an unmet one
  // back to them leaks nothing.
  const missionCriteria = mission
    ? (getMissionByHash(id, mission)?.criteria ?? [])
    : [];

  const stored = getDecisionBySubmission(sub.id);
  // For an OBSERVATION mission Sage judges against its own private eyes — never the url-verifiable brain.
  // The observation verdict (present only for observation missions) tells the board which panel to render.
  const observation = observationFromRow(stored);
  const autopay = autopayForSubmission(listCampaignEvents(id), sub.id);

  // P20 retry-while-held: a thin-but-genuine observation hold can be revised in place (≤3 attempts). The
  // board reads `retry` to offer a resubmit affordance + leak-safe coaching. Counts only — never corpus text.
  // Mirrors the pipeline's retryable rule EXACTLY: only a below-bar, non-fraud hold with attempts left is
  // retryable. A bar-PASSED hold (ready to pay, founder approving) and a fraud hold are NOT — no button.
  const attempt = sub.attempt ?? 1;
  const attemptsLeft = Math.max(0, OBS_MAX_ATTEMPTS - attempt);
  const heldNow = autopay?.state === "held" && sub.status !== "paid";
  const fraudFlagged = !!observation?.barReasons.includes("high_fraud");
  const barPassed = !!observation?.barPass;
  // ...and never for an answer Sage's model could not read: the tester did nothing wrong, and rewriting it
  // would not help. It waits for the builder (the pipeline's `judgeAway`, mirrored from the same shadow).
  const judgeAway = observation?.judgeAway === true && !barPassed;
  const retryable = !!observation && heldNow && !barPassed && !fraudFlagged && attemptsLeft > 0 && !judgeAway;
  const retry =
    observation && heldNow
      ? {
          attempt,
          maxAttempts: OBS_MAX_ATTEMPTS,
          attemptsLeft,
          retryable,
          // THE INVITATION HAS A CLOCK, and the tester is told it. Sage holds their slot while they
          // rewrite (slot-reservation.ts); saying so is what makes "take your time" honest, and it
          // is also what stops a good tester from racing a half-finished account back in.
          reservedMinutes: retryable ? RETRY_RESERVATION_MINUTES : null,
          coaching: retryable
            ? // Name the REQUIREMENT that has no evidence yet when the mission carries a criterion
              // contract — actionable, and leak-free (the criteria are printed on the card the tester
              // is reading). Fall back to the count line for legacy missions with no contract.
              (observationCriteriaCoaching(
                observation.unprovenCriteria ?? [],
                missionCriteria,
                attemptsLeft,
              ) ??
              observationCoaching(observation.distinctSources, observation.keyDistinctSources, attemptsLeft))
            : judgeAway
              ? "Sage's model could not read your answer today, so the builder is reading it. You do not need to change anything."
              : barPassed
              ? "Sage verified your work — the founder is releasing your reward."
              : fraudFlagged
                ? "This submission was flagged for review — the founder is taking a look."
                : `Sage couldn't auto-clear this after ${OBS_MAX_ATTEMPTS} attempts — the founder is reviewing it now.`,
        }
      : // url-lane (gig / grant / testing): why it was held or refused, and whether a revise is open.
        observation
        ? null
        : urlLaneRetry(sub, stored ? briefFromRow(stored) : null, autopay?.state === "held" ? autopay.reason : null);

  return NextResponse.json({
    authed: true,
    submission: {
      id: sub.id,
      status: sub.status,
      payoutTx: sub.payoutTx,
      evidenceUrl: sub.evidenceUrl,
      rejectReason: sub.status === "rejected" ? (sub.rejectReason ?? null) : null,
      // url-verifiable missions carry the brain brief; observation missions carry the observation verdict.
      brief: observation ? null : stored ? briefFromRow(stored) : null,
      observation,
      retry,
      autopay,
      approval: approvalOf(sub, campaign.visibility),
      /**
       * THE CLAIM LINK, AND ONLY TO ITS OWNER.
       *
       * A private-rail payout is escrowed behind a commitment rather than sent to an address, so
       * this link IS the money — whoever holds it collects, which is exactly what makes the
       * collection unlinkable. This route is already own-scope: it resolves the submission from
       * the session wallet, so the secret can only ever reach the worker it belongs to.
       *
       * Never rendered in the founder's console, never in a notification, never in a channel Sage
       * does not control.
       */
      claim: sub.claimSecret
        ? { url: claimUrl(siteUrl(), sub.claimSecret), commitment: sub.claimCommitment }
        : null,
    },
  });
}
