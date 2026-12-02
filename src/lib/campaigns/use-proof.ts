import "server-only";
import { listMissions } from "@/lib/db/campaigns";

/**
 * WORK THAT IS A REAL USE OF A PRODUCT (3 Dec 2026). The founder fixed Sage's promise on 2 Dec: "Sage gets real
 * people to use what you built". A pay-for-work job whose proof is the product used for real (a token launched
 * on a launchpad, checked on chain and signed by its launcher) is that promise, so Earn lists it beside the tests;
 * other pay-for-work jobs stay off the front, as decided on 20 Nov. Such a job is also answered only on its test
 * page, because the signing step lives there (`SolanaLaunchClaim`), never on the old board.
 */
export const USE_PROOF_KINDS: readonly string[] = ["solana_launch"];

/** Does an active mission of this campaign pay for a real use of a product? */
export function paysForRealUse(campaignId: string): boolean {
  return listMissions(campaignId).some(
    (m) => m.status === "active" && USE_PROOF_KINDS.includes((m.verificationContract as { kind?: unknown } | null)?.kind as string),
  );
}
