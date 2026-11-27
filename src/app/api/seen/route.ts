import { NextResponse, type NextRequest } from "next/server";

import { nowSeconds } from "@/lib/db/keys";
import { MAX_SITE_VISITS_PER_DAY, recordSiteVisit, siteVisitsOn } from "@/lib/db/site-visits";
import { visitorId } from "@/lib/db/test-visits";
import { siteUrl } from "@/lib/site";
import { dayOf, isPageKind, siteVia } from "@/lib/site/site-visit";
import { visitorCookie } from "@/lib/site/visitor-cookie";
import { SAGE_HOSTS, looksLikeBot } from "@/lib/test-page/funnel";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

/**
 * POST /api/seen: someone opened one of Sage's own pages (29 Nov 2026). Body `{ page, via, ref }`: `page` is
 * a KIND of page (home, earn, docs, pricing, test, record, other), `via` the first-touch tag the browser
 * kept, `ref` the page the visitor came from.
 *
 * It counts a visitor once per day per kind of page (`site_visits`). What is stored: the day, the kind,
 * one word for the source, and a hash of the random `sg_v` cookie. No IP address, no user agent, no path
 * and no id; the user agent is read once, here, only to leave crawlers out. Always 204.
 */
const nothing = () => new NextResponse(null, { status: 204, headers: { "cache-control": "no-store" } });

function ownHosts(): string[] {
  try {
    return [...SAGE_HOSTS, new URL(siteUrl()).hostname];
  } catch {
    return [...SAGE_HOSTS];
  }
}

export async function POST(req: NextRequest) {
  if (looksLikeBot(req.headers.get("user-agent"))) return nothing();
  const body = (await req.json().catch(() => ({}))) as { page?: unknown; via?: unknown; ref?: unknown };
  // a kind this server does not know is not counted as something else
  if (!isPageKind(body.page)) return nothing();
  const via = typeof body.via === "string" ? body.via.slice(0, 40) : null;
  const ref = typeof body.ref === "string" ? body.ref.slice(0, 500) : null;

  const res = nothing();
  const now = nowSeconds();
  const cookie = visitorCookie(req, res);
  try {
    // a caller that never keeps the cookie is a new visitor every time: past this many, the day takes no new ones
    if (cookie.fresh && siteVisitsOn(dayOf(now)) >= MAX_SITE_VISITS_PER_DAY) return res;
    recordSiteVisit({ page: body.page, via: siteVia({ via, ref }, ownHosts()), visitor: visitorId(cookie.value), now });
  } catch (e) {
    // counting a visit must never break the page that sent it
    console.error("[seen] site visit not recorded:", e instanceof Error ? e.message : e);
  }
  return res;
}
