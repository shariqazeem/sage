import { SAGE_HOSTS, sourceOf } from "@/lib/test-page/funnel";
import { cleanVia } from "./via";

/**
 * WHO CAME TO SAGE'S OWN PAGES, AND FROM WHERE (29 Nov 2026). Pure, and safe for a browser.
 *
 * The founder posts a video with `?via=tiktok` under it. Two things can go wrong: the video brought nobody,
 * or it brought people who did not paste. Pastes alone cannot tell those apart, so each page load is
 * counted once per visitor per day, by KIND of page and by where the visitor came from.
 *
 * What is kept is deliberately small: a kind of page (never a path, never an id), one word for the source,
 * and the hash of a random first-party cookie. No IP address, no user agent, no address of any page.
 */
export const PAGE_KINDS = ["home", "earn", "docs", "pricing", "test", "record", "other"] as const;
export type PageKind = (typeof PAGE_KINDS)[number];
export const isPageKind = (v: unknown): v is PageKind => typeof v === "string" && (PAGE_KINDS as readonly string[]).includes(v);

/** The kind of page a path is. A path it does not know is `other`; nothing of the path survives. */
export function pageKind(pathname: string | null | undefined): PageKind {
  // no path at all is not the home page
  if (!pathname) return "other";
  const path = `/${pathname.split(/[?#]/)[0].replace(/^\/+|\/+$/g, "")}`.toLowerCase();
  if (path === "/") return "home";
  const first = path.split("/")[1];
  if (first === "earn") return "earn";
  if (first === "docs") return "docs";
  if (first === "pricing") return "pricing";
  if (first === "record") return "record";
  // a test's own page; its funnel is counted by the test's own beacon (POST /api/t/<id>/seen)
  if (first === "t" && path.split("/").length > 2) return "test";
  return "other";
}

const SEARCH = /^(?:[a-z0-9-]+\.)*(?:google\.[a-z.]{2,6}|bing\.com|duckduckgo\.com|yahoo\.(?:com|co\.[a-z]{2})|yandex\.[a-z.]{2,6}|baidu\.com|ecosia\.org|startpage\.com|search\.brave\.com|kagi\.com|qwant\.com)$/;

/**
 * Where a visit came from, as one word. The first-touch tag wins when there is one (`?via=tiktok`, kept by
 * `via.ts`); it is whatever short word the link carried. Otherwise the referring page's host decides:
 * `x`, `telegram`, `search` for a search engine, `sage` for a move inside Sage, `direct` for none, and
 * `other` for any other site.
 */
export function siteVia(input: { via?: string | null; ref?: string | null }, ownHosts: readonly string[] = SAGE_HOSTS): string {
  const tag = cleanVia(input.via);
  if (tag) return tag;
  const ref = typeof input.ref === "string" ? input.ref.trim() : "";
  if (ref) {
    try {
      const u = new URL(ref);
      if ((u.protocol === "http:" || u.protocol === "https:") && SEARCH.test(u.hostname.toLowerCase())) return "search";
    } catch {
      return "other";
    }
  }
  const s = sourceOf({ ref }, ownHosts);
  // a move from /earn to another page of Sage is still a move inside Sage
  return s === "earn" ? "sage" : s;
}

/** The UTC day a moment falls on, `YYYY-MM-DD`: the rollup's unit. */
export function dayOf(unixSeconds: number): string {
  return new Date(unixSeconds * 1000).toISOString().slice(0, 10);
}
