// @vitest-environment node
import { generateKeyPairSync, sign } from "node:crypto";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("@/lib/deputy/brain", () => ({ verifySubmission: vi.fn() }));
vi.mock("@/lib/x402/verify-evidence", () => ({ verifyEvidence: vi.fn() }));

import { ensureDecision } from "./decisions";
import { verifySubmission } from "./brain";
import { autopilotGate } from "./autopilot";
import { AUTOPAY_THRESHOLD, type DecisionBrief } from "./brain-core";
import { verifyEvidence } from "@/lib/x402/verify-evidence";
import { createCampaign, createMission, createSubmission, getCampaign, updateCampaignV2Plan } from "@/lib/db/campaigns";
import { campaignIdHash, computeCampaignPlan, missionIdHash } from "@/lib/campaigns/mission-plan";
import { DBC_PROGRAM } from "@/lib/verify/solana";
import { LAUNCH_LINES, b58decode, b58encode, launchClaimMessage } from "@/lib/verify/solana-claim";
import { POOLS, PUBLIC_LAUNCH, SCRIP_CONFIGS } from "@/lib/verify/solana.fixtures";

/**
 * THE SCRIP RUN, THROUGH THE REAL DECISION LAYER (2 Dec 2026). Before the founder's money: every kind of fake
 * launch answer is held by the deterministic Solana check with no model asked and can never pass the autopay
 * gate, and a real launch reaches the judge with the chain's facts and the launcher's own name (as untrusted
 * evidence). The chain is answered from Scrip's real pool bytes; only the judge is stood in for.
 */

const PUBLIC_CONFIGS = [SCRIP_CONFIGS.qqqxPublic, SCRIP_CONFIGS.spyxPublic, SCRIP_CONFIGS.tslaxPublic, SCRIP_CONFIGS.nvdaxPublic];
const PAYEE = "0x1111111111111111111111111111111111111111";
const OTHER = "0x2222222222222222222222222222222222222222";

function keypair() {
  const { publicKey, privateKey } = generateKeyPairSync("ed25519");
  const wallet = b58encode(Buffer.from(publicKey.export({ format: "jwk" }).x as string, "base64url"));
  return { wallet, sign: (m: string) => b58encode(sign(null, Buffer.from(m, "utf8"), privateKey)) };
}

/** Scrip's real pool, with the creator, config and go-live moment of the case at hand */
function poolBytes(creator: string, config: string, liveAt: number): string {
  const d = new Uint8Array(Buffer.from(POOLS.scripPublicQqqx.data, "base64")).slice();
  d.set(b58decode(creator)!, 104);
  d.set(b58decode(config)!, 72);
  new DataView(d.buffer).setBigUint64(296, BigInt(liveAt), true);
  return Buffer.from(d).toString("base64");
}

/** Solana's JSON-RPC, answered from the pools this case defines; anything else is a network refusal */
function solana(pools: Record<string, string>) {
  return vi.fn(async (url: string, init?: { body?: string }) => {
    if (!String(url).includes("solana")) throw new Error(`unexpected fetch: ${url}`);
    const { method, params } = JSON.parse(init?.body ?? "{}") as { method: string; params: unknown[] };
    const reply = (result: unknown) => new Response(JSON.stringify({ jsonrpc: "2.0", id: 1, result }), { status: 200 });
    if (method === "getAccountInfo") {
      const data = pools[params[0] as string];
      return reply({ value: data ? { owner: DBC_PROGRAM, data: [data, "base64"] } : null });
    }
    if (method === "getProgramAccounts") return reply([]);
    if (method === "getSignaturesForAddress") return reply([{ signature: "launchsig", blockTime: 1 }]);
    if (method === "getTransaction") {
      return reply({ blockTime: 1, transaction: { message: { instructions: [{ programId: DBC_PROGRAM, data: PUBLIC_LAUNCH.ixData, accounts: Object.keys(pools) }] } }, meta: { innerInstructions: [] } });
    }
    return reply(null);
  });
}

const payBrief: DecisionBrief = {
  engine: "llm",
  model: "claude-sonnet-5-5",
  provider: "api.anthropic.com",
  criteria: [],
  fraudSignals: [],
  recommendation: "pay",
  reasonCode: "all_criteria_met",
  confidence: 0.93,
  summary: "A real launch on the launchpad, checked on chain.",
  evidenceOk: true,
  contentSha256: "a".repeat(64),
  latencyMs: 5,
  costUsd: 0.001,
  x402PaymentTx: null,
  x402Status: "not_required",
  x402Reason: null,
};

let n = 0;
function seedScripJob() {
  const c = createCampaign({
    title: `scrip-e2e-${++n}`,
    rewardAmount: 10_000_000,
    vaultAddress: `0x${"5".repeat(40)}`,
    posterWallet: `0x${"6".repeat(40)}`,
    chainId: 1088,
    vaultKind: "campaign_v2",
    criteria: [],
  });
  const cid = campaignIdHash(c.id);
  const planDigest = computeCampaignPlan(c.id, [{ missionKey: "launch", rewardBase: BigInt(10_000_000), maxCompletions: BigInt(5) }]).missionPlanDigest;
  updateCampaignV2Plan(c.id, { vaultKind: "campaign_v2", campaignIdHash: cid, missionPlanDigest: planDigest, commitmentVersion: 2 });
  const mid = missionIdHash(c.id, "launch");
  createMission({
    campaignId: c.id,
    missionKey: "launch",
    missionIdHash: mid,
    title: "Launch your own token on Scrip Curve",
    objective: "Deliverable: a token launched on Scrip Curve",
    instructions: "Launch from your own Solana wallet, then paste your pool's address and sign the message with that wallet.",
    targetSurface: "https://scrip.work/curve/launch",
    criteria: [
      "The token is launched on Scrip Curve, on one of its public stock configs.",
      "It went live after this job opened, from the Solana wallet that signs the claim.",
      "It is a token for the person's own project, community or idea, not a copy of a real company, person or token.",
    ],
    evidenceList: ["What is your token for, in a sentence or two?"],
    verifiabilityClass: "url-verifiable",
    verificationContract: { kind: "solana_launch", program: DBC_PROGRAM, configs: PUBLIC_CONFIGS },
    rewardAmount: 10_000_000,
    maxCompletions: 5,
    displayOrder: 0,
  });
  return { c: getCampaign(c.id)!, mid };
}

function answer(campaignId: string, mid: string, payee: string, pool: string, wallet: string, signature: string | null, link = `https://solscan.io/account/${pool}`) {
  const note = ["A token for my reading club.", "", `${LAUNCH_LINES.pool} ${pool}`, `${LAUNCH_LINES.wallet} ${wallet}`, ...(signature ? [`${LAUNCH_LINES.signature} ${signature}`] : [])].join("\n");
  const r = createSubmission({ campaignId, wallet: payee, evidenceUrl: link, note, missionIdHash: mid, missionSpecDigest: null });
  if (!r.ok) throw new Error(`seed failed: ${r.error}`);
  return r.submission.id;
}

/** what the frozen gate would do with this decision on a real-money test with autopay armed */
const wouldPay = (b: DecisionBrief, chainId: number) =>
  autopilotGate({
    autonomy: "autopilot",
    status: "pending",
    chainId,
    mainnetAutopilotEnabled: true,
    engine: b.engine,
    recommendation: b.recommendation,
    hasHighFraud: b.fraudSignals.some((f) => f.severity === "high"),
    confidence: b.confidence,
    threshold: AUTOPAY_THRESHOLD,
  }).pay;

beforeEach(() => {
  vi.clearAllMocks();
  vi.mocked(verifySubmission).mockResolvedValue(payBrief);
  // the explorer link is fetched too; Solscan refuses automated reads, so it comes back unread
  vi.mocked(verifyEvidence).mockResolvedValue({ text: "", contentSha256: null, ok: false, failReason: "blocked", x402PaymentTx: null, x402Status: "not_required", x402Reason: null } as never);
});
afterEach(() => vi.unstubAllGlobals());

describe("the Scrip run through the real decision layer", () => {
  it("a real launch, signed by its creator, reaches the judge with the chain's facts and the launcher's name, and the gate pays it", async () => {
    const { c, mid } = seedScripJob();
    const k = keypair();
    const pool = POOLS.scripPublicQqqx.address;
    vi.stubGlobal("fetch", solana({ [pool]: poolBytes(k.wallet, SCRIP_CONFIGS.qqqxPublic, c.createdAt + 5) }));
    const sid = answer(c.id, mid, PAYEE, pool, k.wallet, k.sign(launchClaimMessage(pool, PAYEE, c.id)));
    const d = await ensureDecision(sid);
    expect(verifySubmission).toHaveBeenCalledTimes(1);
    const sent = JSON.stringify(vi.mocked(verifySubmission).mock.calls[0]);
    expect(sent).toContain("RESULT: PASSED");
    expect(sent).toContain(k.wallet);
    expect(sent).toContain("Name: Nasdaqtest");
    expect(d?.recommendation).toBe("pay");
    expect(wouldPay(d!, c.chainId!)).toBe(true);
  });

  it("an answer with no creator signature is held, no model is asked, and the gate never pays it", async () => {
    const { c, mid } = seedScripJob();
    const k = keypair();
    const pool = POOLS.scripPublicQqqx.address;
    vi.stubGlobal("fetch", solana({ [pool]: poolBytes(k.wallet, SCRIP_CONFIGS.qqqxPublic, c.createdAt + 5) }));
    const d = await ensureDecision(answer(c.id, mid, PAYEE, pool, k.wallet, null));
    expect(verifySubmission).not.toHaveBeenCalled();
    expect(d?.recommendation).toBe("hold");
    expect(d?.engine).toBe("heuristic");
    expect(d?.summary).toMatch(/sign Sage's message/);
    expect(wouldPay(d!, c.chainId!)).toBe(false);
  });

  it("someone else's launch, signed by a stranger's wallet, is held", async () => {
    const { c, mid } = seedScripJob();
    const creator = keypair();
    const stranger = keypair();
    const pool = POOLS.scripPublicQqqx.address;
    vi.stubGlobal("fetch", solana({ [pool]: poolBytes(creator.wallet, SCRIP_CONFIGS.qqqxPublic, c.createdAt + 5) }));
    const d = await ensureDecision(answer(c.id, mid, PAYEE, pool, stranger.wallet, stranger.sign(launchClaimMessage(pool, PAYEE, c.id))));
    expect(verifySubmission).not.toHaveBeenCalled();
    expect(d?.recommendation).toBe("hold");
    expect(wouldPay(d!, c.chainId!)).toBe(false);
  });

  it("a launch on a config the job does not name, or from before the job, is held", async () => {
    const { c, mid } = seedScripJob();
    const k = keypair();
    const pool = POOLS.scripPublicQqqx.address;
    vi.stubGlobal("fetch", solana({ [pool]: poolBytes(k.wallet, SCRIP_CONFIGS.qqqxDemonstration, c.createdAt + 5) }));
    const demo = await ensureDecision(answer(c.id, mid, PAYEE, pool, k.wallet, k.sign(launchClaimMessage(pool, PAYEE, c.id))));
    expect(demo?.recommendation).toBe("hold");

    const { c: c2, mid: mid2 } = seedScripJob();
    vi.stubGlobal("fetch", solana({ [pool]: poolBytes(k.wallet, SCRIP_CONFIGS.qqqxPublic, c2.createdAt - 60) }));
    const early = await ensureDecision(answer(c2.id, mid2, PAYEE, pool, k.wallet, k.sign(launchClaimMessage(pool, PAYEE, c2.id))));
    expect(early?.recommendation).toBe("hold");
    expect(verifySubmission).not.toHaveBeenCalled();
  });

  it("one launch pays one person: the same creator claiming again for another payout wallet is held", async () => {
    const { c, mid } = seedScripJob();
    const k = keypair();
    const pool = POOLS.scripPublicQqqx.address;
    vi.stubGlobal("fetch", solana({ [pool]: poolBytes(k.wallet, SCRIP_CONFIGS.qqqxPublic, c.createdAt + 5) }));
    const first = await ensureDecision(answer(c.id, mid, PAYEE, pool, k.wallet, k.sign(launchClaimMessage(pool, PAYEE, c.id))));
    expect(first?.recommendation).toBe("pay");
    // the same explorer link is refused at the door (duplicate evidence); another link to the same pool gets
    // past that door, and the claim record holds it
    expect(() => answer(c.id, mid, OTHER, pool, k.wallet, k.sign(launchClaimMessage(pool, OTHER, c.id)))).toThrow(/duplicate_evidence/);
    const second = await ensureDecision(answer(c.id, mid, OTHER, pool, k.wallet, k.sign(launchClaimMessage(pool, OTHER, c.id)), `https://scrip.work/curve/${pool}`));
    expect(second?.recommendation).toBe("hold");
    expect(second?.summary).toMatch(/already counted for someone else/);
    expect(verifySubmission).toHaveBeenCalledTimes(1);
  });
});
