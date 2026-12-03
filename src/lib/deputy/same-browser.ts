import "server-only";
import { getLatestSubmissionEvent, recordEvent } from "@/lib/db/campaigns";
import type { Submission } from "@/lib/db/schema";
import { sameBrowserAnswers, type BrowserPeer } from "@/lib/db/submission-browsers";
import { builderDeclined } from "@/lib/campaigns/retry";
import { decodeDetail, encodeDetail } from "@/lib/campaigns/journal";
import { short } from "@/lib/format";
import { notifyTelegram } from "./notify";

/**
 * THE SAME-BROWSER WATCH (3 Dec 2026): one place per person, read from the browser an answer came from.
 *
 * On the first Scrip job one person answered from one in-app browser with three Google accounts in 45 minutes, and
 * another cluster answered from one desktop browser. Each answer looked like a stranger's: a new account and a new
 * wallet. The browser was the same. So an answer sent from a browser another answer on the job came from, with a
 * different wallet, waits for the builder.
 *
 * - The browser is the hash of Sage's own visit cookie (`submission_browsers`), never an IP address or a user agent.
 * - The other answer counts when it holds or held a place: in flight, approved, paid, or declined by the builder. An
 *   answer Sage itself refused took nothing, so a person who tried with the wrong account and then the right one
 *   is not held for it.
 * - A link is written as a `same_browser` event on BOTH answers. The new one is held now; an approved one not yet
 *   paid goes back to the builder (`finalizationFor`). One already paid stays paid, and the builder reads the link.
 * - A shared laptop is two people in one browser, so this only holds, never rejects: the builder pays or declines.
 */

export const SAME_BROWSER_REASON =
  "possible same person: this answer and another on this job were sent from the same browser with different wallets, so it waits for the builder (one place per person)";
export const SAME_BROWSER_EARLIER_REASON =
  "possible same person: a later answer on this job was sent from the same browser with a different wallet, so this one waits for the builder too (one place per person)";

export type SameBrowserWatch = { state: "none" } | { state: "linked"; reason: string };

/** Whether another answer from this browser holds, or held, a place on the job. */
export function holdsAPlace(peer: BrowserPeer): boolean {
  if (peer.status === "rejected") return builderDeclined(peer);
  return peer.status === "pending" || peer.status === "approved" || peer.status === "settling" || peer.status === "paid";
}

export function watchSameBrowser(submission: Pick<Submission, "id" | "campaignId" | "wallet">): SameBrowserWatch {
  const already = sameBrowserReason(submission.id);
  if (already) return { state: "linked", reason: already };
  const others = sameBrowserAnswers(submission.campaignId, submission.id, submission.wallet).filter(holdsAPlace);
  if (others.length === 0) return { state: "none" };

  recordEvent({
    campaignId: submission.campaignId,
    submissionId: submission.id,
    kind: "same_browser",
    detail: encodeDetail(`${short(submission.wallet)} · sent from the same browser as another answer on this job, with another wallet`),
  });
  for (const other of others) {
    if (getLatestSubmissionEvent(other.id, "same_browser")) continue;
    recordEvent({
      campaignId: submission.campaignId,
      submissionId: other.id,
      kind: "same_browser",
      detail: encodeDetail(`${short(other.wallet)} · a later answer on this job came from the same browser, with another wallet`),
    });
  }
  void notifyTelegram(
    `🧭 <b>Same browser, another wallet</b>\n${short(submission.wallet)} on ${submission.campaignId}, from the browser of ` +
      `${others.map((o) => `${short(o.wallet)} (${o.status})`).join(", ")}\n` +
      "The new answer waits for you; an approved one not yet paid waits for you too.",
  );
  return { state: "linked", reason: SAME_BROWSER_REASON };
}

/** What the finalization window reads (synchronously): the link written on this answer, if any. */
export function sameBrowserReason(submissionId: string): string | null {
  const e = getLatestSubmissionEvent(submissionId, "same_browser");
  if (!e || e.kind !== "same_browser") return null;
  return /a later answer/.test(decodeDetail(e.detail).text ?? "") ? SAME_BROWSER_EARLIER_REASON : SAME_BROWSER_REASON;
}
