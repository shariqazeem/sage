import "server-only";
import { and, eq, or } from "drizzle-orm";
import { db } from "@/lib/db";
import { nowSeconds } from "@/lib/db/keys";
import { solanaLaunchClaims } from "@/lib/db/schema";

/**
 * ONE LAUNCH, ONE PERSON (2 Dec 2026). The first answer that passes the `solana_launch` check claims its pool and
 * its creator wallet for the job. Another person naming either is refused; the same person (the same payout
 * wallet) sending again is the same claim. Written only after the chain check passed, so a claim is a fact.
 */
export type LaunchClaim = "claimed" | "same_person" | "taken";

export function claimLaunch(input: { campaignId: string; pool: string; creator: string; wallet: string; submissionId: string }): LaunchClaim {
  const wallet = input.wallet.toLowerCase();
  return db.transaction((tx) => {
    const held = tx
      .select()
      .from(solanaLaunchClaims)
      .where(and(eq(solanaLaunchClaims.campaignId, input.campaignId), or(eq(solanaLaunchClaims.pool, input.pool), eq(solanaLaunchClaims.creator, input.creator))))
      .all();
    if (held.length > 0) return held.every((h) => h.wallet === wallet) ? "same_person" : "taken";
    tx.insert(solanaLaunchClaims)
      .values({ campaignId: input.campaignId, pool: input.pool, creator: input.creator, wallet, submissionId: input.submissionId, createdAt: nowSeconds() })
      .run();
    return "claimed";
  });
}

export type LaunchClaimRow = typeof solanaLaunchClaims.$inferSelect;

/** Every launch the job has counted, each claimed after its chain check passed (and so signed by its creator). */
export function listLaunchClaims(campaignId: string): LaunchClaimRow[] {
  return db.select().from(solanaLaunchClaims).where(eq(solanaLaunchClaims.campaignId, campaignId)).all();
}

/** The launch this answer claimed, if its check passed. */
export function launchClaimOf(campaignId: string, submissionId: string): LaunchClaimRow | null {
  return (
    db
      .select()
      .from(solanaLaunchClaims)
      .where(and(eq(solanaLaunchClaims.campaignId, campaignId), eq(solanaLaunchClaims.submissionId, submissionId)))
      .get() ?? null
  );
}
