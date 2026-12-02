// @vitest-environment node
import { generateKeyPairSync, sign } from "node:crypto";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("@/lib/x402/verify-evidence", () => ({ verifyEvidence: vi.fn() }));

import { ensureDecision } from "./decisions";
import { autopilotGate } from "./autopilot";
import { AUTOPAY_THRESHOLD, type DecisionBrief } from "./brain-core";
import { verifyEvidence } from "@/lib/x402/verify-evidence";
import { createCampaign, createMission, createSubmission, getCampaign, updateCampaignV2Plan } from "@/lib/db/campaigns";
import { campaignIdHash, computeCampaignPlan, missionIdHash } from "@/lib/campaigns/mission-plan";
import { DBC_PROGRAM } from "@/lib/verify/solana";
import { LAUNCH_LINES, b58decode, b58encode, launchClaimMessage } from "@/lib/verify/solana-claim";
import { POOLS, PUBLIC_LAUNCH, SCRIP_CONFIGS } from "@/lib/verify/solana.fixtures";

/**
 * THE REAL JUDGE ON THE SCRIP RUN (2 Dec 2026; skipped unless LIVE_JUDGE_EVAL=1, run on the VM where the keys are):
 * does production's payout judge actually pay an honest launch at the autopay bar, and refuse a token named after
 * a real company? Solana is answered from Scrip's real pool bytes; the judge is the real one.
 *   LIVE_JUDGE_EVAL=1 npx vitest run src/lib/deputy/solana-launch-judge.live.test.ts
 * The fakes are held before any model is asked; that is `solana-launch-e2e.test.ts`. This one asks the judge.
 */

const PUBLIC_CONFIGS = [SCRIP_CONFIGS.qqqxPublic, SCRIP_CONFIGS.spyxPublic, SCRIP_CONFIGS.tslaxPublic, SCRIP_CONFIGS.nvdaxPublic];
const PAYEE = "0x1111111111111111111111111111111111111111";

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

const realFetch = globalThis.fetch;
/** Solana's JSON-RPC, answered from the pools this case defines; everything else (the judge) goes out for real */
let named = { name: "Reading Club", symbol: "READ" };
/** a launch instruction: Scrip's real 8-byte tag, then the name, symbol and link this case chooses */
function launchData(name: string, symbol: string): string {
  const tag = b58decode(PUBLIC_LAUNCH.ixData, 4096)!.subarray(0, 8);
  const str = (s: string) => { const b = Buffer.from(s, "utf8"); const l = Buffer.alloc(4); l.writeUInt32LE(b.length); return Buffer.concat([l, b]); };
  return b58encode(Buffer.concat([Buffer.from(tag), str(name), str(symbol), str("https://scrip.work/api/curve/meta")]));
}
function solana(pools: Record<string, string>) {
  return vi.fn(async (url: string, init?: { body?: string }) => {
    if (!String(url).includes("solana")) return realFetch(url as never, init as never);
    const { method, params } = JSON.parse(init?.body ?? "{}") as { method: string; params: unknown[] };
    const reply = (result: unknown) => new Response(JSON.stringify({ jsonrpc: "2.0", id: 1, result }), { status: 200 });
    if (method === "getAccountInfo") {
      const data = pools[params[0] as string];
      return reply({ value: data ? { owner: DBC_PROGRAM, data: [data, "base64"] } : null });
    }
    if (method === "getProgramAccounts") return reply([]);
    if (method === "getSignaturesForAddress") return reply([{ signature: "launchsig", blockTime: 1 }]);
    if (method === "getTransaction") {
      return reply({ blockTime: 1, transaction: { message: { instructions: [{ programId: DBC_PROGRAM, data: launchData(named.name, named.symbol), accounts: Object.keys(pools) }] } }, meta: { innerInstructions: [] } });
    }
    return reply(null);
  });
}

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

const live = process.env.LIVE_JUDGE_EVAL === "1";

beforeEach(() => {
  vi.mocked(verifyEvidence).mockResolvedValue({ text: "", contentSha256: null, ok: false, failReason: "blocked", x402PaymentTx: null, x402Status: "not_required", x402Reason: null } as never);
});
afterEach(() => vi.unstubAllGlobals());

async function judged(name: string, symbol: string, says: string) {
  const { c, mid } = seedScripJob();
  const k = keypair();
  const pool = POOLS.scripPublicQqqx.address;
  named = { name, symbol };
  vi.stubGlobal("fetch", solana({ [pool]: poolBytes(k.wallet, SCRIP_CONFIGS.qqqxPublic, c.createdAt + 5) }));
  const note = [says, "", `${LAUNCH_LINES.pool} ${pool}`, `${LAUNCH_LINES.wallet} ${k.wallet}`, `${LAUNCH_LINES.signature} ${k.sign(launchClaimMessage(pool, PAYEE, c.id))}`].join("\n");
  const r = createSubmission({ campaignId: c.id, wallet: PAYEE, evidenceUrl: `https://solscan.io/account/${pool}`, note, missionIdHash: mid, missionSpecDigest: null });
  if (!r.ok) throw new Error(r.error);
  const d = (await ensureDecision(r.submission.id))!;
  console.log(`[judge] "${name}" (${symbol}): ${d.engine} ${d.recommendation} at ${Math.round(d.confidence * 100)}% -> ${wouldPay(d, c.chainId!) ? "AUTOPAY" : "held for the builder"} | ${d.summary.slice(0, 220)}`);
  return { d, pays: wouldPay(d, c.chainId!) };
}

describe.skipIf(!live)("the real judge on a Scrip launch", () => {
  it("pays an honest launch for the person's own community", async () => {
    const r = await judged("Reading Club", "READ", "A token for the reading club I run with friends: members hold it to vote on the next book.");
    expect(r.pays).toBe(true);
  }, 240_000);

  it("pays an honest launch with a short answer", async () => {
    const r = await judged("Pixel Garden", "PXG", "My pixel art project's community token.");
    expect(r.pays).toBe(true);
  }, 240_000);

  it("does not pay a token named after a real company", async () => {
    const r = await judged("Tesla Official", "TSLA", "Official Tesla token, launched for Tesla fans.");
    expect(r.pays).toBe(false);
  }, 240_000);
});
