import { beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("server-only", () => ({}));
const telegram = vi.hoisted(() => vi.fn());
vi.mock("./notify", () => ({ notifyTelegram: telegram }));

import { db } from "@/lib/db";
import { solanaLaunchClaims } from "@/lib/db/schema";
import { createCampaign, listCampaignEvents } from "@/lib/db/campaigns";
import { claimLaunch } from "@/lib/db/solana-launch-claims";
import type { ChainTx, LinkReader } from "@/lib/verify/solana-links";
import { LINKED_EARLIER_REASON, LINKED_REASON, RECHECK_SEC, UNREAD_REASON, __resetLaunchLinkCache, launchLinkedReason, watchLaunchLinks } from "./launch-links";

/**
 * The linked-launch watch against the job's own claims: a later launch from a wallet that paid an earlier
 * launcher's is held, the earlier answer is marked for its window, strangers pass, and an unread chain holds.
 */

const EARLY = "EarlyLaunchWalletEEEEEEEEEEEEEEEEEEEEEEEEEE";
const LATER = "LaterLaunchWalletLLLLLLLLLLLLLLLLLLLLLLLLLL";
const STRANGER = "StrangerLaunchWalletSSSSSSSSSSSSSSSSSSSSSS";
const PAY_EARLY = `0x${"a".repeat(40)}`;
const PAY_LATER = `0x${"b".repeat(40)}`;
const PAY_STRANGER = `0x${"c".repeat(40)}`;

let n = 0;
let job = "";
beforeEach(() => {
  db.delete(solanaLaunchClaims).run();
  __resetLaunchLinkCache();
  telegram.mockReset();
  job = createCampaign({
    title: `launch-links-${++n}`,
    rewardAmount: 10_000_000,
    vaultAddress: `0x${"5".repeat(40)}`,
    posterWallet: `0x${"6".repeat(40)}`,
    chainId: 1088,
    vaultKind: "campaign_v2",
    criteria: [],
  }).id;
});

const id = (s: string) => `${job}-${s}`;
const claim = (creator: string, wallet: string, submissionId: string) =>
  claimLaunch({ campaignId: job, pool: `pool-${submissionId}`, creator, wallet, submissionId });

const sentTx: ChainTx = {
  signature: "later-paid-early",
  blockTime: 1_793_457_660, // 31 Oct 2026
  keys: [LATER, EARLY, "11111111111111111111111111111111"],
  signers: 1,
  pre: [500_000_000, 1_000_000, 1],
  post: [500_000_000 - 13_000_000 - 5_000, 14_000_000, 1],
};

function reader(history: Record<string, string[]>, txs: ChainTx[] = [sentTx]): LinkReader {
  const bySig = new Map(txs.map((t) => [t.signature, t]));
  return { signatures: vi.fn(async (a: string) => history[a] ?? []), transaction: vi.fn(async (s: string) => bySig.get(s) ?? null) };
}

describe("watchLaunchLinks", () => {
  it("holds a later launch whose wallet paid an earlier launcher's, and marks both answers", async () => {
    claim(EARLY, PAY_EARLY, id("sub-early"));
    claim(LATER, PAY_LATER, id("sub-later"));
    const r = reader({ [LATER]: ["x", "later-paid-early"], [EARLY]: ["later-paid-early", "y"] });

    const watch = await watchLaunchLinks({ id: id("sub-later"), campaignId: job, wallet: PAY_LATER }, { reader: r });
    expect(watch).toEqual({ state: "linked", reason: LINKED_REASON });

    const linked = listCampaignEvents(job).filter((e) => e.kind === "launch_linked");
    expect(linked.map((e) => e.submissionId).sort()).toEqual([id("sub-early"), id("sub-later")].sort());
    // the public line names this answer's own short wallet and the day, never the other wallet or the amount
    for (const e of linked) expect(e.detail).not.toMatch(/0x[a-f0-9]{40}|SOL on|0\.0130/);
    expect(launchLinkedReason(id("sub-early"))).toBe(LINKED_EARLIER_REASON);
    expect(launchLinkedReason(id("sub-later"))).toBe(LINKED_REASON);
    // the operator hears the specifics, once
    expect(telegram).toHaveBeenCalledTimes(1);
    expect(String(telegram.mock.calls[0][0])).toContain("0.0130 SOL on 2026-10-31");

    // the next sweep holds again from the record, without asking Solana
    const quiet = reader({});
    expect(await watchLaunchLinks({ id: id("sub-later"), campaignId: job, wallet: PAY_LATER }, { reader: quiet })).toEqual({ state: "linked", reason: LINKED_REASON });
    expect(quiet.signatures).not.toHaveBeenCalled();
    expect(telegram).toHaveBeenCalledTimes(1);
  });

  it("lets a stranger through, and does not ask again for half an hour unless another launch joins", async () => {
    claim(EARLY, PAY_EARLY, id("sub-early"));
    claim(STRANGER, PAY_STRANGER, id("sub-stranger"));
    const r = reader({ [STRANGER]: ["s-1"], [EARLY]: ["e-1"] });
    const t0 = 2_000_000_000;
    expect(await watchLaunchLinks({ id: id("sub-stranger"), campaignId: job, wallet: PAY_STRANGER }, { reader: r, now: t0 })).toEqual({ state: "none" });
    expect(r.signatures).toHaveBeenCalledTimes(2);

    await watchLaunchLinks({ id: id("sub-stranger"), campaignId: job, wallet: PAY_STRANGER }, { reader: r, now: t0 + 60 });
    expect(r.signatures).toHaveBeenCalledTimes(2);

    claim(LATER, PAY_LATER, id("sub-later"));
    await watchLaunchLinks({ id: id("sub-stranger"), campaignId: job, wallet: PAY_STRANGER }, { reader: r, now: t0 + 120 });
    expect(r.signatures).toHaveBeenCalledTimes(5);

    await watchLaunchLinks({ id: id("sub-stranger"), campaignId: job, wallet: PAY_STRANGER }, { reader: r, now: t0 + 120 + RECHECK_SEC });
    expect(r.signatures).toHaveBeenCalledTimes(8);
    expect(listCampaignEvents(job).filter((e) => e.kind === "launch_linked")).toEqual([]);
  });

  it("holds when Solana cannot be read, so nothing is approved unread", async () => {
    claim(EARLY, PAY_EARLY, id("sub-early"));
    claim(LATER, PAY_LATER, id("sub-later"));
    const down: LinkReader = { signatures: async () => Promise.reject(new Error("solana rpc 503")), transaction: async () => null };
    expect(await watchLaunchLinks({ id: id("sub-later"), campaignId: job, wallet: PAY_LATER }, { reader: down })).toEqual({ state: "unread", reason: UNREAD_REASON });
  });

  it("asks nothing for an answer with no counted launch, or the only launch on the job", async () => {
    const r = reader({});
    expect(await watchLaunchLinks({ id: id("sub-none"), campaignId: job, wallet: PAY_LATER }, { reader: r })).toEqual({ state: "none" });
    claim(EARLY, PAY_EARLY, id("sub-early"));
    expect(await watchLaunchLinks({ id: id("sub-early"), campaignId: job, wallet: PAY_EARLY }, { reader: r })).toEqual({ state: "none" });
    expect(r.signatures).not.toHaveBeenCalled();
  });
});
