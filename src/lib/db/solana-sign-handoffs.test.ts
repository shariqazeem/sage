import { beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("server-only", () => ({}));

import { db } from "@/lib/db";
import { solanaSignHandoffs } from "@/lib/db/schema";
import { HANDOFF_MAX_ATTEMPTS, HANDOFF_TTL_SECONDS, createHandoff, keepSignature, noteAttempt, readHandoff } from "./solana-sign-handoffs";

/** The link a phone signs a launch through: short-lived, one per person per test, stored only as its hash. */

const PAYEE = "0xB1bB1B6fEfa081A6078d091cd9a0C8422c2292A7";
const make = (over: Partial<{ campaignId: string; payee: string; pool: string; now: number }> = {}) =>
  createHandoff({ campaignId: "job-1", missionIdHash: "0xm1", payee: PAYEE, pool: "pool-1", now: 1_000, ...over });

beforeEach(() => {
  db.delete(solanaSignHandoffs).run();
});

describe("a signing link", () => {
  it("reads back by its token, names the payee in lowercase, and never stores the token itself", () => {
    const { token, expiresAt } = make();
    expect(expiresAt).toBe(1_000 + HANDOFF_TTL_SECONDS);
    const h = readHandoff(token, 1_001);
    expect(h).toMatchObject({ campaignId: "job-1", missionIdHash: "0xm1", payee: PAYEE.toLowerCase(), pool: "pool-1", signature: null });
    const rows = db.select().from(solanaSignHandoffs).all();
    expect(rows).toHaveLength(1);
    expect(JSON.stringify(rows)).not.toContain(token);
  });

  it("is replaced by the next one the same person makes on the same test", () => {
    const first = make();
    const second = make({ pool: "pool-2", now: 1_100 });
    expect(readHandoff(first.token, 1_101)).toBeNull();
    expect(readHandoff(second.token, 1_101)?.pool).toBe("pool-2");
    // another person's link, or the same person's on another test, is left alone
    const other = make({ payee: "0x000000000000000000000000000000000000dEaD", now: 1_102 });
    const elsewhere = make({ campaignId: "job-2", now: 1_103 });
    expect(readHandoff(second.token, 1_104)).not.toBeNull();
    expect(readHandoff(other.token, 1_104)).not.toBeNull();
    expect(readHandoff(elsewhere.token, 1_104)).not.toBeNull();
  });

  it("expires, and refuses a token that is not one", () => {
    const { token } = make();
    expect(readHandoff(token, 1_000 + HANDOFF_TTL_SECONDS + 1)).toBeNull();
    expect(noteAttempt(token, 1_000 + HANDOFF_TTL_SECONDS + 1)).toBe("gone");
    expect(keepSignature(token, "w", "s", 1_000 + HANDOFF_TTL_SECONDS + 1)).toBe(false);
    for (const bad of ["", "short", "../../etc/passwd", "x".repeat(65)]) expect(readHandoff(bad, 1_001)).toBeNull();
  });

  it("takes only so many signatures, good or bad", () => {
    const { token } = make();
    for (let i = 0; i < HANDOFF_MAX_ATTEMPTS; i++) expect(noteAttempt(token, 1_001)).not.toBe("spent");
    expect(noteAttempt(token, 1_001)).toBe("spent");
  });

  it("keeps the latest checked signature, so a person can switch accounts and sign again", () => {
    const { token } = make();
    expect(keepSignature(token, "wallet-a", "sig-a", 1_010)).toBe(true);
    expect(keepSignature(token, "wallet-b", "sig-b", 1_020)).toBe(true);
    expect(readHandoff(token, 1_021)).toMatchObject({ wallet: "wallet-b", signature: "sig-b", signedAt: 1_020 });
  });
});
