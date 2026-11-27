import { describe, expect, it } from "vitest";
import { dayOf, pageKind, siteVia } from "./site-visit";

/** Site visits, the pure parts: a kind of page and one word for the source. Nothing else is kept. */
describe("the kind of page", () => {
  it("names Sage's own pages", () => {
    expect(pageKind("/")).toBe("home");
    expect(pageKind("/earn")).toBe("earn");
    expect(pageKind("/earn/")).toBe("earn");
    expect(pageKind("/docs")).toBe("docs");
    expect(pageKind("/docs/how-it-works")).toBe("docs");
    expect(pageKind("/pricing")).toBe("pricing");
    expect(pageKind("/t/launch-acme-1a2b3c")).toBe("test");
    expect(pageKind("/record")).toBe("record");
    expect(pageKind("/record/0xdf70f6e8e656e5bb714ff0e8ca176d76f26890e3")).toBe("record");
  });

  it("calls everything else other, and keeps nothing of the path", () => {
    for (const path of ["/workspace/account", "/ledger", "/c/gig-1", "/t", "/earnings", "/docsy", "/vs/x", "", null, undefined]) expect(pageKind(path), String(path)).toBe("other");
    expect(pageKind("/Earn?via=tiktok#top")).toBe("earn");
  });
});

describe("where a visit came from", () => {
  it("is the first-touch tag when there is one, whatever the referrer", () => {
    expect(siteVia({ via: "tiktok", ref: "https://www.google.com/" })).toBe("tiktok");
    expect(siteVia({ via: " DM ", ref: "" })).toBe("dm");
    // a tag that is not a short word is no tag
    expect(siteVia({ via: "me@example.com", ref: "https://t.co/x" })).toBe("x");
  });

  it("is otherwise the referrer's class", () => {
    expect(siteVia({ ref: "https://t.co/abc" })).toBe("x");
    expect(siteVia({ ref: "https://x.com/sagepaysai/status/1" })).toBe("x");
    expect(siteVia({ ref: "https://t.me/sagetests/4" })).toBe("telegram");
    for (const ref of ["https://www.google.com/", "https://google.co.uk/search?q=sage", "https://www.bing.com/search", "https://duckduckgo.com/", "https://search.brave.com/search", "https://yandex.ru/search"]) {
      expect(siteVia({ ref }), ref).toBe("search");
    }
    expect(siteVia({ ref: "https://sagepays.xyz/earn" })).toBe("sage");
    expect(siteVia({ ref: "https://sagepays.xyz/" })).toBe("sage");
    expect(siteVia({ ref: "https://news.ycombinator.com/item?id=1" })).toBe("other");
    expect(siteVia({ ref: "" })).toBe("direct");
    expect(siteVia({})).toBe("direct");
    expect(siteVia({ ref: "not a url" })).toBe("other");
    // a lookalike of a search engine is another site
    expect(siteVia({ ref: "https://google.com.evil.example/" })).toBe("other");
    expect(siteVia({ ref: "https://notgoogle.com/" })).toBe("other");
  });
});

describe("the day", () => {
  it("is the UTC date", () => {
    expect(dayOf(1_795_000_000)).toBe("2026-11-18");
    expect(dayOf(Date.UTC(2026, 10, 29, 23, 59, 59) / 1000)).toBe("2026-11-29");
    expect(dayOf(Date.UTC(2026, 10, 30, 0, 0, 0) / 1000)).toBe("2026-11-30");
  });
});
