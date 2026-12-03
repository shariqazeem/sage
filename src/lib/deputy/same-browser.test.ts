import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { NextRequest } from "next/server";

vi.mock("server-only", () => ({}));
const telegram = vi.hoisted(() => vi.fn());
vi.mock("./notify", () => ({ notifyTelegram: telegram }));

import { seedV2Campaign } from "@/lib/campaigns/campaign-v2.fixture";
import { encodeDetail } from "@/lib/campaigns/journal";
import { createSubmission, getSubmission, listCampaignEvents, recordEvent, updateSubmission } from "@/lib/db/campaigns";
import { recordSubmissionBrowser } from "@/lib/db/submission-browsers";
import { readVisitorCookie } from "@/lib/site/visitor-cookie";
import { finalizationFor } from "./finalization-db";
import { LINKED_EARLIER_REASON } from "./launch-links";
import { SAME_BROWSER_EARLIER_REASON, SAME_BROWSER_REASON, sameBrowserReason, watchSameBrowser } from "./same-browser";

/**
 * The same-browser watch on a real (in-memory) ledger: a second wallet answering from a browser another answer on
 * the job came from waits for the builder, both answers are marked, an answer Sage refused took no place, and an
 * approved answer tied to another goes back to the builder instead of being paid or revoked.
 */

let n = 0;
function two() {
  n += 1;
  const hex = (k: number, pad: string) => `0x${k.toString(16).padStart(40, pad)}`;
  const f = seedV2Campaign({ wallet: hex(n * 7 + 1, "a") });
  const r = createSubmission({ campaignId: f.campaign.id, wallet: hex(n * 7 + 2, "d"), note: `the second answer, number ${n}`, missionIdHash: f.mission.missionIdHash });
  if (!r.ok) throw new Error(r.error);
  return { campaignId: f.campaign.id, first: f.submission, second: r.submission };
}
const browse = (submissionId: string, campaignId: string, visitor: string) => recordSubmissionBrowser({ submissionId, campaignId, visitor, at: 1_800_000_000 });
const marks = (campaignId: string) => listCampaignEvents(campaignId).filter((e) => e.kind === "same_browser");

beforeEach(() => telegram.mockReset());

describe("watchSameBrowser", () => {
  it("holds a second wallet from the same browser, marks both answers, and tells the operator once", () => {
    const { campaignId, first, second } = two();
    browse(first.id, campaignId, "browser-1");
    browse(second.id, campaignId, "browser-1");

    expect(watchSameBrowser(second)).toEqual({ state: "linked", reason: SAME_BROWSER_REASON });
    expect(marks(campaignId).map((e) => e.submissionId).sort()).toEqual([first.id, second.id].sort());
    // the tester's line names only their own short wallet, never the other answer's
    for (const e of marks(campaignId)) expect(e.detail).not.toMatch(/0x[0-9a-f]{40}/);
    expect(sameBrowserReason(first.id)).toBe(SAME_BROWSER_EARLIER_REASON);
    expect(telegram).toHaveBeenCalledTimes(1);

    // the next sweep holds again from the record, and says nothing new
    expect(watchSameBrowser(second)).toEqual({ state: "linked", reason: SAME_BROWSER_REASON });
    expect(telegram).toHaveBeenCalledTimes(1);
  });

  it("says nothing for answers from different browsers, or an answer with no browser kept", () => {
    const { campaignId, first, second } = two();
    expect(watchSameBrowser(second)).toEqual({ state: "none" });
    browse(first.id, campaignId, "browser-a");
    browse(second.id, campaignId, "browser-b");
    expect(watchSameBrowser(second)).toEqual({ state: "none" });
    expect(marks(campaignId)).toEqual([]);
    expect(telegram).not.toHaveBeenCalled();
  });

  it("an answer Sage itself refused took no place; one the builder declined did", () => {
    const { campaignId, first, second } = two();
    browse(first.id, campaignId, "browser-1");
    browse(second.id, campaignId, "browser-1");
    updateSubmission(first.id, { status: "rejected", rejectReason: "The work-proof check didn't pass: that wallet didn't launch this pool." });
    expect(watchSameBrowser(second)).toEqual({ state: "none" });
    updateSubmission(first.id, { rejectReason: "The builder said: this job pays one place per person." });
    expect(watchSameBrowser(second)).toEqual({ state: "linked", reason: SAME_BROWSER_REASON });
  });
});

describe("finalizationFor — an approved answer tied to another goes back to the builder", () => {
  afterEach(() => {
    process.env.AUTOPAY_FINALIZE_MINUTES = "0";
  });

  it("at once, inside the window, and a founder's release still settles it", () => {
    process.env.AUTOPAY_FINALIZE_MINUTES = "30";
    const { campaignId, first, second } = two();
    const now = 1_800_000_000;
    recordEvent({ campaignId, submissionId: first.id, kind: "autopay_approved", detail: "approved", createdAt: now - 60 });
    updateSubmission(first.id, { status: "approved" });
    browse(first.id, campaignId, "browser-1");
    browse(second.id, campaignId, "browser-1");
    watchSameBrowser(second);

    expect(finalizationFor(getSubmission(first.id)!, "listed", now)).toEqual({ state: "hold", reason: SAME_BROWSER_EARLIER_REASON });
    recordEvent({ campaignId, submissionId: first.id, kind: "submission_approved", detail: "released", createdAt: now - 30 });
    expect(finalizationFor(getSubmission(first.id)!, "listed", now)).toEqual({ state: "release" });
  });

  it("a linked launch goes back to the builder the same way, never revoked", () => {
    process.env.AUTOPAY_FINALIZE_MINUTES = "30";
    const { campaignId, first } = two();
    const now = 1_800_000_000;
    recordEvent({ campaignId, submissionId: first.id, kind: "autopay_approved", detail: "approved", createdAt: now - 3600 });
    recordEvent({
      campaignId,
      submissionId: first.id,
      kind: "launch_linked",
      detail: encodeDetail("0xaaaa…aa08 · a later launch on this job came from a wallet linked to this one by a direct SOL transfer (2026-10-31)"),
    });
    expect(finalizationFor(getSubmission(first.id)!, "listed", now)).toEqual({ state: "hold", reason: LINKED_EARLIER_REASON });
  });
});

describe("the submit door keeps the browser", () => {
  it("reads Sage's visit cookie as it is, and never makes one up", () => {
    const req = (cookie?: string) => new NextRequest("https://sagepays.xyz/api/campaigns/x/submit", { method: "POST", headers: cookie ? { cookie } : {} });
    expect(readVisitorCookie(req("sg_v=abcdefghijklmnop1234"))).toBe("abcdefghijklmnop1234");
    expect(readVisitorCookie(req("sg_v=short"))).toBeNull();
    expect(readVisitorCookie(req())).toBeNull();
  });

  it("records the browser's hash before the pipeline runs, and never sets a cookie at the answer's door", () => {
    const src = readFileSync(resolve(process.cwd(), "src/app/api/campaigns/[id]/submit/route.ts"), "utf8");
    const keep = src.indexOf("recordSubmissionBrowser({");
    expect(keep).toBeGreaterThan(-1);
    expect(src).toContain("visitor: visitorId(browser)");
    expect(src).toContain("readVisitorCookie(req)");
    expect(src).not.toMatch(/[^d]visitorCookie\(req, /);
    expect(keep).toBeLessThan(src.indexOf("await runDeputyOnSubmission(submissionId)"));
  });
});
