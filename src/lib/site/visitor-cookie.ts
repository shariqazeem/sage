import "server-only";
import { randomBytes } from "node:crypto";
import type { NextRequest, NextResponse } from "next/server";

/**
 * THE ONE VISIT-COUNTING COOKIE (`sg_v`). A random value, first-party, read by the test page's beacon and by
 * the site's (POST /api/t/<id>/seen, POST /api/seen), and stored only as a hash (`visitorId`).
 *
 * The submit route also reads it, never sets it, to keep one place per person: an answer keeps the hash of the
 * browser it came from, and two answers on one job from one browser with different wallets wait for the builder
 * (`src/lib/deputy/same-browser.ts`, 3 Dec 2026).
 *
 * Kept under 13 months, the usual bound for a visit-counting cookie that needs no banner: no IP address, no
 * user agent, never shared, never read by another site.
 */
export const VISITOR_COOKIE = "sg_v";
export const VISITOR_COOKIE_MAX_AGE = 390 * 24 * 3600;
const SHAPE = /^[A-Za-z0-9_-]{16,64}$/;

/** The visitor's cookie value. A missing or malformed one is replaced, and the new one is set on the response. */
export function visitorCookie(req: NextRequest, res: NextResponse): { value: string; fresh: boolean } {
  const have = req.cookies.get(VISITOR_COOKIE)?.value ?? "";
  if (SHAPE.test(have)) return { value: have, fresh: false };
  const value = randomBytes(16).toString("base64url");
  res.cookies.set(VISITOR_COOKIE, value, {
    httpOnly: true,
    sameSite: "lax",
    secure: process.env.NODE_ENV === "production",
    path: "/",
    maxAge: VISITOR_COOKIE_MAX_AGE,
  });
  return { value, fresh: true };
}

/** The visitor's cookie value as it is, or null. Never sets one: the answer's door reads it, and only a visit writes it. */
export function readVisitorCookie(req: NextRequest): string | null {
  const have = req.cookies.get(VISITOR_COOKIE)?.value ?? "";
  return SHAPE.test(have) ? have : null;
}
