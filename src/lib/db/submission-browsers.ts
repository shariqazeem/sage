import "server-only";
import { and, eq, inArray, ne } from "drizzle-orm";
import { db } from "@/lib/db";
import { submissionBrowsers, submissions } from "@/lib/db/schema";

/**
 * THE BROWSER EACH ANSWER CAME FROM (migration 0084, 3 Dec 2026). The rows behind the same-browser watch
 * (`src/lib/deputy/same-browser.ts`): the hash of Sage's own visit cookie, written by the submit route, never an IP
 * address or a user agent.
 */

export function recordSubmissionBrowser(input: { submissionId: string; campaignId: string; visitor: string; at: number }): void {
  db.insert(submissionBrowsers).values(input).onConflictDoNothing().run();
}

export interface BrowserPeer {
  id: string;
  wallet: string;
  status: string;
  rejectReason: string | null;
}

/** The other answers on this job sent from a browser this answer was sent from, with another wallet. */
export function sameBrowserAnswers(campaignId: string, submissionId: string, wallet: string): BrowserPeer[] {
  const mine = db
    .select({ visitor: submissionBrowsers.visitor })
    .from(submissionBrowsers)
    .where(and(eq(submissionBrowsers.campaignId, campaignId), eq(submissionBrowsers.submissionId, submissionId)))
    .all()
    .map((r) => r.visitor);
  if (mine.length === 0) return [];
  const ids = [
    ...new Set(
      db
        .select({ id: submissionBrowsers.submissionId })
        .from(submissionBrowsers)
        .where(and(eq(submissionBrowsers.campaignId, campaignId), inArray(submissionBrowsers.visitor, mine), ne(submissionBrowsers.submissionId, submissionId)))
        .all()
        .map((r) => r.id),
    ),
  ];
  if (ids.length === 0) return [];
  const me = wallet.toLowerCase();
  return db
    .select({ id: submissions.id, wallet: submissions.wallet, status: submissions.status, rejectReason: submissions.rejectReason })
    .from(submissions)
    .where(and(eq(submissions.campaignId, campaignId), inArray(submissions.id, ids)))
    .all()
    .filter((s) => s.wallet.toLowerCase() !== me);
}
