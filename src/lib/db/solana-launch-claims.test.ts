import { beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("server-only", () => ({}));

import { db } from "@/lib/db";
import { solanaLaunchClaims } from "@/lib/db/schema";
import { claimLaunch } from "./solana-launch-claims";

/** One launch, one person: a pool and the wallet that created it count once per job. */

const A = "0xAAAA000000000000000000000000000000000001";
const B = "0xbbbb000000000000000000000000000000000002";
const claim = (over: Partial<{ campaignId: string; pool: string; creator: string; wallet: string }> = {}) =>
  claimLaunch({ campaignId: "job-1", pool: "pool-1", creator: "creator-1", wallet: A, submissionId: "s", ...over });

beforeEach(() => {
  db.delete(solanaLaunchClaims).run();
});

describe("claiming a launch", () => {
  it("is the first passing answer's, and the same person sending again is the same claim", () => {
    expect(claim()).toBe("claimed");
    expect(claim({ wallet: A.toLowerCase() })).toBe("same_person");
  });

  it("refuses another person naming the same pool, or another pool by the same creator", () => {
    expect(claim()).toBe("claimed");
    expect(claim({ wallet: B })).toBe("taken");
    expect(claim({ wallet: B, pool: "pool-2" })).toBe("taken");
  });

  it("lets another person claim another launch, and the same launch on another job", () => {
    expect(claim()).toBe("claimed");
    expect(claim({ wallet: B, pool: "pool-2", creator: "creator-2" })).toBe("claimed");
    expect(claim({ wallet: B, campaignId: "job-2" })).toBe("claimed");
  });
});
