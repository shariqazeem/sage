import { beforeEach, describe, expect, it, vi } from "vitest";

/**
 * THE LINKED-LAUNCH WATCH IN THE REAL PIPELINE (3 Dec 2026). The same consistent campaign that settles in the
 * identity suite is held, before any payout is requested, when the watch says its launch is linked to another on
 * the job or that Solana could not be read. Only the chain transport, evidence fetch and brain are faked.
 */

vi.mock("@/lib/deputy/brain", () => ({ verifySubmission: vi.fn() }));
vi.mock("@/lib/x402/verify-evidence", () => ({ verifyEvidence: vi.fn() }));
vi.mock("./notify", () => ({ notifyTelegram: vi.fn() }));
vi.mock("@/lib/telegram/bot", () => ({ announceCampaignSettled: vi.fn(), announceCampaignBlocked: vi.fn() }));

import { runDeputyOnSubmission } from "./pipeline";
import { verifySubmission } from "./brain";
import { __approveForTest, __clearTestApprovals } from "./model-policy";
import { verifyEvidence } from "@/lib/x402/verify-evidence";
import { getSubmission } from "@/lib/db/campaigns";
import { V2_OPERATOR, makeFakeAdapter, payBrief, seedV2Campaign } from "@/lib/campaigns/campaign-v2.fixture";
import type { DecisionBrief } from "./brain-core";
import { LINKED_REASON, UNREAD_REASON, type LaunchLinkWatch } from "./launch-links";
import { SAME_BROWSER_REASON } from "./same-browser";

// the identity suite's own setup: an approved judge identity, evidence that loads, and a brief that says pay
const payDecisionBrief: DecisionBrief = {
  ...payBrief(),
  engine: "llm",
  model: "google/gemini-3.1-flash-lite-preview",
  evidenceOk: true,
  contentSha256: "a".repeat(64),
  latencyMs: 1000,
  costUsd: 0.0003,
  x402PaymentTx: null,
  x402Status: "not_required",
  x402Reason: null,
};

beforeEach(() => {
  vi.clearAllMocks();
  __clearTestApprovals();
  __approveForTest({ provider: "api.commonstack.ai", model: "google/gemini-3.1-flash-lite-preview", promptVersion: "payout-v1", parserVersion: "payout-parse-v3" });
  vi.mocked(verifyEvidence).mockResolvedValue({
    text: "the app loads",
    contentSha256: "a".repeat(64),
    ok: true,
    failReason: undefined,
    x402PaymentTx: null,
    x402Status: "not_required",
    x402Reason: null,
  } as never);
  vi.mocked(verifySubmission).mockResolvedValue(payDecisionBrief);
});

function run(watch: LaunchLinkWatch) {
  const f = seedV2Campaign();
  const calls = { requestPayout: 0 };
  const launchLinks = vi.fn(async () => watch);
  const deps = { campaignAdapter: makeFakeAdapter(f, { calls }), operatorAddress: () => V2_OPERATOR, launchLinks };
  return { f, calls, launchLinks, result: runDeputyOnSubmission(f.submission.id, deps) };
}

describe("the pipeline holds a linked or unread launch before any payout", () => {
  it("a launch linked to another on the job is held with the reason, and nothing is requested from the vault", async () => {
    const { f, calls, launchLinks, result } = run({ state: "linked", reason: LINKED_REASON });
    const r = await result;
    expect(launchLinks).toHaveBeenCalledTimes(1);
    expect(r).toMatchObject({ action: "held", reason: LINKED_REASON });
    expect(calls.requestPayout).toBe(0);
    expect(getSubmission(f.submission.id)?.status).toBe("pending");
  });

  it("a launch Solana could not be read for is held too, and asked again on the next sweep", async () => {
    const { calls, result } = run({ state: "unread", reason: UNREAD_REASON });
    expect(await result).toMatchObject({ action: "held", reason: UNREAD_REASON });
    expect(calls.requestPayout).toBe(0);
  });

  it("a clean read changes nothing: the same campaign settles", async () => {
    const { calls, result } = run({ state: "none" });
    expect((await result).action).toBe("settled");
    expect(calls.requestPayout).toBe(1);
  });
});

describe("the pipeline holds a second wallet from the same browser before any payout", () => {
  it("held with the reason, after a clean launch read, and nothing is requested from the vault", async () => {
    const f = seedV2Campaign();
    const calls = { requestPayout: 0 };
    const sameBrowser = vi.fn(() => ({ state: "linked" as const, reason: SAME_BROWSER_REASON }));
    const r = await runDeputyOnSubmission(f.submission.id, {
      campaignAdapter: makeFakeAdapter(f, { calls }),
      operatorAddress: () => V2_OPERATOR,
      launchLinks: async () => ({ state: "none" }),
      sameBrowser,
    });
    expect(sameBrowser).toHaveBeenCalledTimes(1);
    expect(r).toMatchObject({ action: "held", reason: SAME_BROWSER_REASON });
    expect(calls.requestPayout).toBe(0);
  });
});
