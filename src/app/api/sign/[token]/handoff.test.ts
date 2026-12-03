import { generateKeyPairSync, sign as edSign, type KeyObject } from "node:crypto";
import { beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("server-only", () => ({}));

/**
 * A LAUNCH SIGNED IN THE WALLET'S OWN APP (3 Dec 2026). A phone splits Google (only in the normal browser) from the
 * Solana wallet (only in its own app), so the test page makes a link, the wallet's app signs through it, and the page
 * collects the signature. These run both routes against the real store and real ed25519 signatures: the link grants
 * nothing, a signature is checked before it is kept, and only the payee's own session collects it.
 */

let session: string | null = null;
vi.mock("@/lib/auth/session", () => ({ getSessionAddress: async () => session }));
let campaign: Record<string, unknown> | null = null;
vi.mock("@/lib/db/campaigns", () => ({
  getCampaign: (id: string) => (campaign && campaign.id === id ? campaign : null),
  getMissionByHash: (_c: string, hash: string) =>
    hash === "0xm1"
      ? { missionIdHash: "0xm1", status: "active", verificationContract: { kind: "solana_launch" } }
      : hash === "0xother"
        ? { missionIdHash: "0xother", status: "active", verificationContract: { kind: "url_reachable" } }
        : null,
}));
let poolAccount: (() => Promise<{ owner: string; data: Uint8Array } | null>) | null = null;
vi.mock("@/lib/verify/solana", async (importOriginal) => {
  const real = await importOriginal<typeof import("@/lib/verify/solana")>();
  return {
    ...real,
    solanaReader: () => ({
      account: () => (poolAccount ? poolAccount() : Promise.resolve(null)),
      poolsOfMint: async () => [],
    }),
  };
});

import { db } from "@/lib/db";
import { solanaSignHandoffs } from "@/lib/db/schema";
import { DBC_POOL_SIZE, DBC_PROGRAM } from "@/lib/verify/solana";
import { b58decode, b58encode, launchClaimMessage } from "@/lib/verify/solana-claim";
import { POST as makeLink } from "../../t/[id]/launch-sign/route";
import { GET, POST } from "./route";

const PAYEE = "0xB1bB1B6fEfa081A6078d091cd9a0C8422c2292A7";
const POOL = "74A6X2ahw11dWUKdUVgf5j7zeK95K6y9RPogWsk5Y3p1";

function keypair(): { address: string; key: KeyObject } {
  const { publicKey, privateKey } = generateKeyPairSync("ed25519");
  const raw = publicKey.export({ format: "der", type: "spki" }).subarray(12);
  return { address: b58encode(new Uint8Array(raw)), key: privateKey };
}
const signed = (key: KeyObject, message: string) => b58encode(new Uint8Array(edSign(null, Buffer.from(message, "utf8"), key)));

/** A Dynamic Bonding Curve pool account whose creator is `creator`, in the measured layout. */
function poolOf(creator: string): { owner: string; data: Uint8Array } {
  const data = new Uint8Array(DBC_POOL_SIZE);
  data.set(b58decode(creator)!, 104);
  return { owner: DBC_PROGRAM, data };
}

const req = (body: unknown) => new Request("https://sagepays.xyz/x", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body) }) as never;
const make = async (body: unknown = { mission: "0xm1", pool: POOL }, id = "gig-1") => (await makeLink(req(body), { params: Promise.resolve({ id }) })) as Response;
const read = async (token: string) => (await GET(req({}), { params: Promise.resolve({ token }) })) as Response;
const send = async (token: string, body: unknown) => (await POST(req(body), { params: Promise.resolve({ token }) })) as Response;
const linkToken = async () => ((await (await make()).json()) as { token: string }).token;

beforeEach(() => {
  db.delete(solanaSignHandoffs).run();
  session = PAYEE;
  campaign = { id: "gig-1", settlementRail: "evm", status: "live", title: "Launch your own token" };
  poolAccount = null;
});

describe("making a link", () => {
  it("is for the signed-in person only, on a live test's launch mission, for a real address", async () => {
    session = null;
    expect((await make()).status).toBe(401);
    session = PAYEE;
    expect((await make({ mission: "0xother", pool: POOL })).status).toBe(404);
    expect((await make({ mission: "0xm1", pool: "not-an-address" })).status).toBe(400);
    campaign = { ...campaign, status: "completed" };
    expect((await make()).status).toBe(409);
    campaign = { ...campaign, status: "live", settlementRail: "starknet" };
    expect((await make()).status).toBe(404);
  });

  it("takes the launch's page link as well as the bare address, and returns only a path", async () => {
    const res = await make({ mission: "0xm1", pool: `https://scrip.work/curve/${POOL}` });
    expect(res.status).toBe(200);
    const json = (await res.json()) as { token: string; path: string };
    expect(json.path).toBe(`/sign/${json.token}`);
    const shown = (await (await read(json.token)).json()) as { pool: string; payee: string; message: string; signed: boolean };
    expect(shown).toMatchObject({ pool: POOL, payee: PAYEE.toLowerCase(), signed: false });
    expect(shown.message).toBe(launchClaimMessage(POOL, PAYEE, "gig-1"));
  });
});

describe("signing through the link", () => {
  it("keeps only a signature over the link's own message", async () => {
    const token = await linkToken();
    const launcher = keypair();
    expect((await send(token, { wallet: launcher.address, signature: signed(launcher.key, launchClaimMessage(POOL, "0x000000000000000000000000000000000000dEaD", "gig-1")) })).status).toBe(400);
    expect((await send(token, { wallet: launcher.address, signature: "nope" })).status).toBe(400);
    expect(((await (await read(token)).json()) as { signed: boolean }).signed).toBe(false);
  });

  it("tells the person at once when the account that signed did not launch the token, and names the one that did", async () => {
    const token = await linkToken();
    const launcher = keypair();
    const other = keypair();
    poolAccount = async () => poolOf(launcher.address);
    const res = await send(token, { wallet: other.address, signature: signed(other.key, launchClaimMessage(POOL, PAYEE, "gig-1")) });
    expect(res.status).toBe(409);
    expect(((await res.json()) as { error: string }).error).toContain(launcher.address.slice(0, 6));
    // switching to the launching account on the same link works
    expect((await send(token, { wallet: launcher.address, signature: signed(launcher.key, launchClaimMessage(POOL, PAYEE, "gig-1")) })).status).toBe(200);
  });

  it("refuses a signature from the very address the link names as the launch: that was the launcher's wallet", async () => {
    const launcher = keypair();
    const token = ((await (await make({ mission: "0xm1", pool: launcher.address })).json()) as { token: string }).token;
    const res = await send(token, { wallet: launcher.address, signature: signed(launcher.key, launchClaimMessage(launcher.address, PAYEE, "gig-1")) });
    expect(res.status).toBe(400);
    expect(((await res.json()) as { error: string }).error).toMatch(/your wallet's address, not your launch's/);
    expect(((await (await read(token)).json()) as { signed: boolean }).signed).toBe(false);
  });

  it("hands the signature back only to the session the link pays; anyone else sees that it is signed", async () => {
    const token = await linkToken();
    const launcher = keypair();
    poolAccount = async () => poolOf(launcher.address);
    const signature = signed(launcher.key, launchClaimMessage(POOL, PAYEE, "gig-1"));
    expect((await send(token, { wallet: launcher.address, signature })).status).toBe(200);

    session = PAYEE.toLowerCase();
    expect(await (await read(token)).json()).toMatchObject({ signed: true, wallet: launcher.address, signature });
    session = null;
    const stranger = (await (await read(token)).json()) as Record<string, unknown>;
    expect(stranger.signed).toBe(true);
    expect(stranger.signature).toBeUndefined();
    expect(stranger.wallet).toBeUndefined();
  });

  it("still takes a good signature when Solana cannot be read: the answer's own check is the gate", async () => {
    const token = await linkToken();
    const launcher = keypair();
    poolAccount = async () => {
      throw new Error("rpc 429");
    };
    expect((await send(token, { wallet: launcher.address, signature: signed(launcher.key, launchClaimMessage(POOL, PAYEE, "gig-1")) })).status).toBe(200);
  });

  it("answers 404 for a link that is not one", async () => {
    expect((await read("A".repeat(32))).status).toBe(404);
    expect((await send("A".repeat(32), { wallet: POOL, signature: "x" })).status).toBe(404);
  });
});
