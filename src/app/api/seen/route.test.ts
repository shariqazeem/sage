import { beforeEach, describe, expect, it, vi } from "vitest";
import { NextRequest } from "next/server";

/**
 * Site visits on real rows: a visitor is counted once per day per kind of page, with the first source seen,
 * and nothing but a day, a kind, a word and a hash is kept.
 */
vi.mock("server-only", () => ({}));

import { sql } from "drizzle-orm";
import { db } from "@/lib/db";
import { siteVisits } from "@/lib/db/schema";
import { reapSiteVisits, recordSiteVisit, SITE_VISIT_KEEP_DAYS } from "@/lib/db/site-visits";
import { visitorId } from "@/lib/db/test-visits";
import { dayOf } from "@/lib/site/site-visit";
import { POST } from "./route";

const BROWSER = "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/130.0.0.0 Safari/537.36";
const NOW = Date.UTC(2026, 10, 29, 12, 0, 0) / 1000;
const beacon = (body: unknown, opts: { cookie?: string; ua?: string | null } = {}) => {
  const headers: Record<string, string> = { "content-type": "application/json" };
  if (opts.ua !== null) headers["user-agent"] = opts.ua ?? BROWSER;
  if (opts.cookie) headers.cookie = `sg_v=${opts.cookie}`;
  return POST(new NextRequest("https://sagepays.xyz/api/seen", { method: "POST", body: JSON.stringify(body), headers }));
};
const cookieOf = (res: Response): string | null => /sg_v=([^;]+)/.exec(res.headers.get("set-cookie") ?? "")?.[1] ?? null;
const rows = () => db.select().from(siteVisits).all();

beforeEach(() => db.delete(siteVisits).run());

describe("the daily rollup", () => {
  it("counts a visitor once per day per kind of page, and keeps the first source", () => {
    expect(recordSiteVisit({ page: "home", via: "tiktok", visitor: "v1", now: NOW })).toBe(true);
    // the same person, the same page, later that day, from somewhere else: already counted
    expect(recordSiteVisit({ page: "home", via: "direct", visitor: "v1", now: NOW + 3600 })).toBe(false);
    // another page that day, another person, and the next day are each their own count
    expect(recordSiteVisit({ page: "docs", via: "tiktok", visitor: "v1", now: NOW + 60 })).toBe(true);
    expect(recordSiteVisit({ page: "home", via: "x", visitor: "v2", now: NOW })).toBe(true);
    expect(recordSiteVisit({ page: "home", via: "direct", visitor: "v1", now: NOW + 86_400 })).toBe(true);
    expect(rows().map((r) => [r.day, r.page, r.via, r.visitor]).sort()).toEqual([
      ["2026-11-29", "docs", "tiktok", "v1"],
      ["2026-11-29", "home", "tiktok", "v1"],
      ["2026-11-29", "home", "x", "v2"],
      ["2026-11-30", "home", "direct", "v1"],
    ]);
  });

  it("removes what is older than 90 days and nothing newer", () => {
    recordSiteVisit({ page: "home", via: "x", visitor: "old", now: NOW - (SITE_VISIT_KEEP_DAYS + 1) * 86_400 });
    recordSiteVisit({ page: "home", via: "x", visitor: "edge", now: NOW - SITE_VISIT_KEEP_DAYS * 86_400 });
    recordSiteVisit({ page: "home", via: "x", visitor: "new", now: NOW });
    expect(reapSiteVisits(NOW)).toBe(1);
    expect(rows().map((r) => r.visitor).sort()).toEqual(["edge", "new"]);
  });

  it("has no column for an IP address, a user agent, a path or an id", () => {
    const columns = db.all<{ name: string }>(sql`PRAGMA table_info(site_visits)`).map((c) => c.name);
    expect(columns.sort()).toEqual(["day", "first_at", "page", "via", "visitor"]);
  });
});

describe("POST /api/seen", () => {
  it("sets the one visitor cookie and counts the visit with its source", async () => {
    const first = await beacon({ page: "home", via: "tiktok", ref: "https://www.google.com/" });
    expect(first.status).toBe(204);
    const cookie = cookieOf(first)!;
    expect(cookie).toMatch(/^[A-Za-z0-9_-]{16,}$/);
    expect(first.headers.get("set-cookie")).toMatch(/HttpOnly/i);
    expect(rows()).toHaveLength(1);
    expect(rows()[0]).toMatchObject({ day: dayOf(Math.floor(Date.now() / 1000)), page: "home", via: "tiktok", visitor: visitorId(cookie) });

    // the same visitor again: no new cookie, no new row; another kind of page is one more
    const again = await beacon({ page: "home", via: "tiktok" }, { cookie });
    expect(cookieOf(again)).toBeNull();
    await beacon({ page: "pricing", ref: "https://sagepays.xyz/" }, { cookie });
    expect(rows().map((r) => [r.page, r.via]).sort()).toEqual([["home", "tiktok"], ["pricing", "sage"]]);
  });

  it("classes a visit with no tag by where it came from", async () => {
    await beacon({ page: "home", ref: "https://www.google.com/" });
    await beacon({ page: "home", ref: "https://t.co/abc" });
    await beacon({ page: "home" });
    expect(rows().map((r) => r.via).sort()).toEqual(["direct", "search", "x"]);
  });

  it("counts nothing for a bot, and nothing for a page kind it does not know", async () => {
    expect((await beacon({ page: "home" }, { ua: "Twitterbot/1.0" })).status).toBe(204);
    expect((await beacon({ page: "home" }, { ua: null })).status).toBe(204);
    for (const page of ["/t/launch-acme-1a2b3c", "admin", "", null, 7]) {
      const res = await beacon({ page });
      expect(res.status).toBe(204);
      expect(cookieOf(res)).toBeNull();
    }
    expect(rows()).toEqual([]);
  });
});
