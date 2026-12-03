import "server-only";
import type { Submission } from "@/lib/db/schema";
import { getDecisionBySubmission, getLatestSubmissionEvent, listSubmissions, listSubmissionsForDedup } from "@/lib/db/campaigns";
import { linkedWalletsOf } from "@/lib/campaigns/wallet-links";
import { personWallets, sameNullifierWallets } from "@/lib/identity/person";
import { otherPeoplesWork } from "./dedup";
import { launchLinkedReason } from "./launch-links";
import { sameBrowserReason } from "./same-browser";
import { matured, revocationReason, windowSecondsFor } from "./finalization";

export type Finalization =
  | { state: "release" }
  | { state: "waiting"; finalizesAt: number }
  | { state: "finalize" }
  | { state: "revoke"; reason: string }
  /** linked to another answer on this job (a launch wallet, a browser): back to the builder, who decides it */
  | { state: "hold"; reason: string };

/**
 * Where an approved submission stands. A founder's explicit release (a `submission_approved` event
 * newer than any `autopay_approved`) settles now. An agent approval waits out its window, then the
 * watch runs against everything on the campaign — including what arrived after the approval.
 */
export function finalizationFor(sub: Submission, visibility: "listed" | "unlisted" | null | undefined, nowSec: number): Finalization {
  const agent = getLatestSubmissionEvent(sub.id, "autopay_approved");
  const founder = getLatestSubmissionEvent(sub.id, "submission_approved");
  if (!agent || (founder && founder.createdAt >= agent.createdAt)) return { state: "release" };
  // ONE PLACE PER PERSON (3 Dec 2026): an answer tied to another on this job since the approval, by a launch wallet
  // (launch-links.ts) or a browser (same-browser.ts), goes back to the builder at once, never revoked: one of the
  // two may be the person's real one, and the builder decides which, if either, is paid.
  const linked = launchLinkedReason(sub.id) ?? sameBrowserReason(sub.id);
  if (linked) return { state: "hold", reason: linked };
  const windowSec = windowSecondsFor(visibility);
  if (!matured(agent.createdAt, windowSec, nowSec)) return { state: "waiting", finalizesAt: agent.createdAt + windowSec };
  const decision = getDecisionBySubmission(sub.id);
  const reason = revocationReason({
    me: { note: sub.note, contentSha256: decision?.contentSha256 ?? null, artifactFingerprint: decision?.artifactFingerprint ?? null },
    others: otherPeoplesWork(listSubmissionsForDedup(sub.campaignId, sub.id), personWallets(sub.wallet)),
    linkedWallets: linkedWalletsOf(sub.wallet),
    personWallets: sameNullifierWallets(sub.wallet),
    peerWallets: listSubmissions(sub.campaignId).filter((s) => s.id !== sub.id).map((s) => s.wallet),
    selfWallet: sub.wallet,
  });
  return reason ? { state: "revoke", reason } : { state: "finalize" };
}
