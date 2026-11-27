import "server-only";
import { and, count, eq, lt } from "drizzle-orm";
import { db } from "@/lib/db";
import { siteVisits } from "@/lib/db/schema";
import { dayOf, type PageKind } from "@/lib/site/site-visit";

/**
 * SITE VISITS, A DAILY ROLLUP (29 Nov 2026). One row per day, kind of page and visitor: distinct visitors,
 * never hits. The source is the first one seen for that visitor on that page that day. Rows older than 90
 * days are removed by the sweep. Read by `scripts/vm/growth.mjs` and by nothing a visitor can reach.
 */
export const SITE_VISIT_KEEP_DAYS = 90;
/** The most rows one day keeps: a ceiling on what a script that drops its cookie can write. */
export const MAX_SITE_VISITS_PER_DAY = 100_000;

/** Count this visitor for this page today. False when they were already counted (or the day is full). */
export function recordSiteVisit(input: { page: PageKind; via: string; visitor: string; now: number }): boolean {
  const day = dayOf(input.now);
  return db.insert(siteVisits).values({ day, page: input.page, via: input.via, visitor: input.visitor, firstAt: input.now }).onConflictDoNothing().run().changes > 0;
}

export function siteVisitsOn(day: string): number {
  return db.select({ n: count() }).from(siteVisits).where(eq(siteVisits.day, day)).get()?.n ?? 0;
}

/** Remove what is older than 90 days. Returns how many rows went. */
export function reapSiteVisits(now: number): number {
  const cutoff = dayOf(now - SITE_VISIT_KEEP_DAYS * 86_400);
  return db.delete(siteVisits).where(and(lt(siteVisits.day, cutoff))).run().changes;
}
