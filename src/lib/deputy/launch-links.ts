import "server-only";
import { getLatestSubmissionEvent, recordEvent } from "@/lib/db/campaigns";
import type { Submission } from "@/lib/db/schema";
import { launchClaimOf, listLaunchClaims } from "@/lib/db/solana-launch-claims";
import { decodeDetail, encodeDetail } from "@/lib/campaigns/journal";
import { short } from "@/lib/format";
import { launchLinks, linkReader, type LaunchLink, type LinkReader } from "@/lib/verify/solana-links";
import { notifyTelegram } from "./notify";

/**
 * THE LINKED-LAUNCH WATCH (3 Dec 2026): a launch answer whose Solana wallet paid, or was paid by, another launch
 * wallet already counted on the job waits for the builder. The chain rule is `solana-links.ts`; this is where it
 * meets the job.
 *
 * - Runs in the payout pipeline after every cheap check and before approval, so an answer is never approved
 *   while its launch is unread: a chain that cannot be read HOLDS the answer, and the next sweep asks again
 *   (the way the pace cap holds and lets go).
 * - A link is written as a `launch_linked` event on BOTH answers. The later one is held now; the earlier one, if it
 *   is approved and not yet paid, goes back to the builder (`finalizationFor` reads the event), never revoked: one
 *   of the two may be the person's real launch. One already paid stays paid, and the builder reads the link.
 * - The reason the tester can read names no wallet and no amount. The operator's chat gets the specifics once.
 * - A clean read is not asked again for 30 minutes unless another launch joins the job (`RECHECK_SEC`).
 * - Holds only. It never rejects, never pays, and the builder's release still pays a held answer.
 */

export const RECHECK_SEC = 30 * 60;

export const LINKED_REASON = "possible same person: this launch's wallet and another launcher's on this job have sent each other SOL, so it waits for the builder (one place per person)";
export const LINKED_EARLIER_REASON = "possible same person: a later launch on this job came from a wallet that has sent SOL to or from this one's (one place per person)";
export const UNREAD_REASON = "Sage couldn't read Solana to check this launch against the others on this job yet, and checks again in a few minutes";

export type LaunchLinkWatch = { state: "none" } | { state: "linked"; reason: string } | { state: "unread"; reason: string };

const clean = new Map<string, { key: string; at: number }>();

/** Test seam. */
export function __resetLaunchLinkCache(): void {
  clean.clear();
}

const day = (unix: number | null) => (unix ? new Date(unix * 1000).toISOString().slice(0, 10) : "an unknown day");

export async function watchLaunchLinks(
  submission: Pick<Submission, "id" | "campaignId" | "wallet">,
  deps: { reader?: LinkReader; now?: number } = {},
): Promise<LaunchLinkWatch> {
  const mine = launchClaimOf(submission.campaignId, submission.id);
  if (!mine) return { state: "none" };
  const already = launchLinkedReason(submission.id);
  if (already) return { state: "linked", reason: already };

  const wallet = submission.wallet.toLowerCase();
  const others = listLaunchClaims(submission.campaignId).filter((c) => c.submissionId !== submission.id && c.wallet !== wallet && c.creator !== mine.creator);
  if (others.length === 0) return { state: "none" };

  const now = deps.now ?? Math.floor(Date.now() / 1000);
  const key = others
    .map((o) => o.creator)
    .sort()
    .join(",");
  const seen = clean.get(submission.id);
  if (seen && seen.key === key && now - seen.at < RECHECK_SEC) return { state: "none" };

  let links: LaunchLink[];
  try {
    links = await launchLinks(
      mine.creator,
      others.map((o) => ({ creator: o.creator, submissionId: o.submissionId })),
      deps.reader ?? linkReader(),
    );
  } catch (e) {
    console.warn("[launch-links] solana unread:", e instanceof Error ? e.message : String(e));
    return { state: "unread", reason: UNREAD_REASON };
  }
  if (links.length === 0) {
    clean.set(submission.id, { key, at: now });
    return { state: "none" };
  }

  clean.delete(submission.id);
  const byId = new Map(others.map((o) => [o.submissionId, o]));
  recordEvent({
    campaignId: submission.campaignId,
    submissionId: submission.id,
    kind: "launch_linked",
    detail: encodeDetail(`${short(submission.wallet)} · launch wallet linked to another launch on this job by a direct SOL transfer (${day(links[0].transfer.at)})`),
  });
  for (const link of links) {
    const other = byId.get(link.other.submissionId);
    const when = day(link.transfer.at);
    const sol = (link.transfer.lamports / 1e9).toFixed(4);
    if (other && !getLatestSubmissionEvent(other.submissionId, "launch_linked")) {
      recordEvent({
        campaignId: submission.campaignId,
        submissionId: other.submissionId,
        kind: "launch_linked",
        detail: encodeDetail(`${short(other.wallet)} · a later launch on this job came from a wallet linked to this one by a direct SOL transfer (${when})`),
      });
    }
    void notifyTelegram(
      `🔗 <b>Linked launches</b>\n${short(submission.wallet)} and ${other ? short(other.wallet) : "another answer"} on ${submission.campaignId}\n` +
        `Their launch wallets ${short(link.transfer.from)} → ${short(link.transfer.to)}: ${sol} SOL on ${when} (tx ${link.transfer.signature.slice(0, 10)}…)\n` +
        "The new answer waits for you; an approved one not yet paid waits for you too.",
    );
  }
  return { state: "linked", reason: LINKED_REASON };
}

/** What the finalization window reads (synchronously): the link written on this answer, if any. */
export function launchLinkedReason(submissionId: string): string | null {
  const e = getLatestSubmissionEvent(submissionId, "launch_linked");
  if (!e || e.kind !== "launch_linked") return null;
  return /a later launch/.test(decodeDetail(e.detail).text ?? "") ? LINKED_EARLIER_REASON : LINKED_REASON;
}
