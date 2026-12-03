import { describe, expect, it } from "vitest";
import { BUILDER_DECLINED_FINAL, builderDeclined, retryVerdict, MAX_ATTEMPTS } from "./retry";
import { urlLaneRetry } from "./retry-coaching";

describe("retryVerdict — refused or held gig work can be revised; approved, paid and fraud holds cannot", () => {
  const sub = (status: string, attempt = 1) => ({ status, attempt }) as never;
  it("allows a refused submission and a plain hold, up to the attempt cap", () => {
    expect(retryVerdict(sub("rejected"), { recommendation: "hold" }).ok).toBe(true);
    expect(retryVerdict(sub("pending"), { recommendation: "review", fraudSignals: [{ severity: "low" }] }).ok).toBe(true);
    expect(retryVerdict(sub("pending"), null).ok).toBe(true);
    expect(retryVerdict(sub("rejected", MAX_ATTEMPTS), { recommendation: "hold" }).ok).toBe(false);
  });
  it("refuses paid, settling, approved, and fraud holds", () => {
    expect(retryVerdict(sub("paid"), null).ok).toBe(false);
    expect(retryVerdict(sub("settling"), null).ok).toBe(false);
    expect(retryVerdict(sub("pending"), { recommendation: "pay" }).ok).toBe(false);
    expect(retryVerdict(sub("pending"), { recommendation: "hold", fraudSignals: [{ severity: "high" }] }).ok).toBe(false);
  });

  it("a founder's refusal outranks a stale pay brief — the refused worker may republish and resubmit", () => {
    expect(retryVerdict({ status: "rejected", attempt: 1 }, { recommendation: "pay" }).ok).toBe(true);
    expect(retryVerdict({ status: "pending", attempt: 1 }, { recommendation: "pay" }).ok).toBe(false);
  });

  it("the builder's own decline is final: the declined person cannot send the answer again (the Scrip job, 3 Dec)", () => {
    const declined = { status: "rejected", attempt: 1, rejectReason: "The builder said: this launch is one person's second place." };
    const v = retryVerdict(declined, { recommendation: "hold" });
    expect(v).toEqual({ ok: false, error: BUILDER_DECLINED_FINAL });
    expect(builderDeclined(declined)).toBe(true);
    // a refusal Sage made is still something to fix
    expect(retryVerdict({ status: "rejected", attempt: 1, rejectReason: "That signature isn't from the wallet that launched this pool." }, null).ok).toBe(true);
    // the mark only closes a declined answer
    expect(builderDeclined({ status: "pending", rejectReason: "The builder said: x" })).toBe(false);
  });
});

describe("urlLaneRetry: a builder's decline shows their words and no invitation to resubmit", () => {
  it("is not retryable and says the decision is final", () => {
    const r = urlLaneRetry({ status: "rejected", attempt: 1, rejectReason: "The builder said: one place per person." }, { recommendation: "hold" }, null);
    expect(r?.retryable).toBe(false);
    expect(r?.coaching).toBe(`The builder said: one place per person. ${BUILDER_DECLINED_FINAL}`);
  });
});
