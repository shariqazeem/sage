import "server-only";
import { createHash, randomBytes } from "node:crypto";
import { and, eq, gte, lt, sql } from "drizzle-orm";
import { db } from "@/lib/db";
import { nowSeconds } from "@/lib/db/keys";
import { solanaSignHandoffs } from "@/lib/db/schema";

/**
 * A LAUNCH SIGNED IN THE WALLET'S OWN APP (3 Dec 2026). The first launchers came from X on their phones, and a phone
 * splits the two things the launch claim needs: Google signs a person in only in their normal browser (it refuses
 * an app's own browser), and their Solana wallet signs only inside its own app. So the test page, signed in, makes
 * a link; the wallet's app opens it and signs the very message the page would have asked for; the signature waits
 * here until the page that made the link collects it.
 *
 * Nothing here is trusted. The link carries no session and grants nothing: the signature is checked against the
 * message before it is kept, and the answer it ends up in is checked exactly like one signed on the page (the
 * pool's creator, on chain, must have signed). The token is stored only as its hash.
 */
export const HANDOFF_TTL_SECONDS = 30 * 60;
/** signatures one link accepts, good or bad: enough to switch accounts and sign again, not a door to hammer */
export const HANDOFF_MAX_ATTEMPTS = 12;

export type Handoff = typeof solanaSignHandoffs.$inferSelect;

const TOKEN = /^[A-Za-z0-9_-]{24,64}$/;
const keyOf = (token: string) => createHash("sha256").update(token).digest("hex");

/** One live link per person per test: a new one replaces the last, and expired links are cleared on the way. */
export function createHandoff(input: { campaignId: string; missionIdHash: string; payee: string; pool: string; now?: number }): { token: string; expiresAt: number } {
  const now = input.now ?? nowSeconds();
  const token = randomBytes(24).toString("base64url");
  const payee = input.payee.toLowerCase();
  const expiresAt = now + HANDOFF_TTL_SECONDS;
  db.transaction((tx) => {
    tx.delete(solanaSignHandoffs).where(lt(solanaSignHandoffs.expiresAt, now)).run();
    tx.delete(solanaSignHandoffs).where(and(eq(solanaSignHandoffs.campaignId, input.campaignId), eq(solanaSignHandoffs.payee, payee))).run();
    tx.insert(solanaSignHandoffs)
      .values({ key: keyOf(token), campaignId: input.campaignId, missionIdHash: input.missionIdHash, payee, pool: input.pool, createdAt: now, expiresAt })
      .run();
  });
  return { token, expiresAt };
}

/** The live link behind a token, or null (unknown, malformed or expired). */
export function readHandoff(token: string, now: number = nowSeconds()): Handoff | null {
  if (!TOKEN.test(token)) return null;
  const row = db.select().from(solanaSignHandoffs).where(eq(solanaSignHandoffs.key, keyOf(token))).get();
  return row && row.expiresAt >= now ? row : null;
}

/**
 * Count one signature sent to a link, before it is checked. "gone" when the link is unknown or expired, "spent" past
 * `HANDOFF_MAX_ATTEMPTS`; otherwise the link, to check the signature against.
 */
export function noteAttempt(token: string, now: number = nowSeconds()): Handoff | "gone" | "spent" {
  if (!TOKEN.test(token)) return "gone";
  const key = keyOf(token);
  const counted = db
    .update(solanaSignHandoffs)
    .set({ attempts: sql`${solanaSignHandoffs.attempts} + 1` })
    .where(and(eq(solanaSignHandoffs.key, key), gte(solanaSignHandoffs.expiresAt, now), lt(solanaSignHandoffs.attempts, HANDOFF_MAX_ATTEMPTS)))
    .run();
  if (counted.changes === 1) return db.select().from(solanaSignHandoffs).where(eq(solanaSignHandoffs.key, key)).get() ?? "gone";
  const row = db.select().from(solanaSignHandoffs).where(eq(solanaSignHandoffs.key, key)).get();
  return row && row.expiresAt >= now ? "spent" : "gone";
}

/** Keep a CHECKED signature on its link. The latest one stands, so a person who signed with the wrong account can
 *  switch and sign again on the same link. */
export function keepSignature(token: string, wallet: string, signature: string, now: number = nowSeconds()): boolean {
  if (!TOKEN.test(token)) return false;
  const done = db
    .update(solanaSignHandoffs)
    .set({ wallet, signature, signedAt: now })
    .where(and(eq(solanaSignHandoffs.key, keyOf(token)), gte(solanaSignHandoffs.expiresAt, now)))
    .run();
  return done.changes === 1;
}
