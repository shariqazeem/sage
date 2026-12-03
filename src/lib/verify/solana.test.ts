// @vitest-environment node
import { generateKeyPairSync, sign } from "node:crypto";
import { describe, expect, it } from "vitest";

import type { SolanaLaunchContract } from "./contract";
import { DBC_PROGRAM, decodeDbcPool, launchArgs, verifySolanaLaunch, verifySolanaSignature, type SolanaReader } from "./solana";
import { LAUNCH_LINES, b58decode, b58encode, launchClaimMessage } from "./solana-claim";
import { POOLS, PUBLIC_LAUNCH, SCRIP_CONFIGS } from "./solana.fixtures";

/**
 * The check behind a paid launch, against Scrip Curve's two real mainnet pools. A pool is paid for only when the
 * chain says it is on the launchpad's own config, went live after the job, and its creator signed the claim.
 */

const bytes = (b64: string) => new Uint8Array(Buffer.from(b64, "base64"));
const PUBLIC = POOLS.scripPublicQqqx;
const DEMO = POOLS.scripDemoQqqx;
const CONTRACT: SolanaLaunchContract = {
  kind: "solana_launch",
  program: DBC_PROGRAM,
  configs: [SCRIP_CONFIGS.qqqxPublic, SCRIP_CONFIGS.spyxPublic, SCRIP_CONFIGS.tslaxPublic, SCRIP_CONFIGS.nvdaxPublic],
};
const PAYEE = "0x1111111111111111111111111111111111111111";
const TEST = "test-scrip-1";
const JOB_LIVE = 1_795_000_000;

/** a Solana keypair this test can sign with: the raw 32-byte public key, base58 */
function keypair() {
  const { publicKey, privateKey } = generateKeyPairSync("ed25519");
  const raw = Buffer.from(publicKey.export({ format: "jwk" }).x as string, "base64url");
  return { wallet: b58encode(raw), sign: (msg: string) => b58encode(sign(null, Buffer.from(msg, "utf8"), privateKey)) };
}

/** the real public pool's bytes, with its creator, config and go-live moment set for the case at hand */
function poolBytes(opts: { creator?: string; config?: string; liveAt?: number }): Uint8Array {
  const d = bytes(PUBLIC.data).slice();
  if (opts.creator) d.set(b58decode(opts.creator)!, 104);
  if (opts.config) d.set(b58decode(opts.config)!, 72);
  if (opts.liveAt !== undefined) new DataView(d.buffer).setBigUint64(296, BigInt(opts.liveAt), true);
  return d;
}

function reader(accounts: Record<string, { owner: string; data: Uint8Array }>, poolsOfMint: Record<string, string[]> = {}): SolanaReader {
  return {
    account: async (a) => accounts[a] ?? null,
    poolsOfMint: async (_p, mint) => poolsOfMint[mint] ?? [],
  };
}

const answer = (pool: string, wallet: string, signature: string) =>
  ["A token for my reading club.", "", `${LAUNCH_LINES.pool} ${pool}`, `${LAUNCH_LINES.wallet} ${wallet}`, `${LAUNCH_LINES.signature} ${signature}`].join("\n");

describe("decoding a real pool", () => {
  it("reads Scrip's public QQQx pool as the chain has it", () => {
    const p = decodeDbcPool(PUBLIC.address, PUBLIC.owner, bytes(PUBLIC.data));
    expect(p).not.toBeNull();
    expect(p!.config).toBe(SCRIP_CONFIGS.qqqxPublic);
    expect(p!.activationUnix).toBe(1793632044); // 2 Nov 2026 15:07:24 UTC, its creation transaction's own time
    expect(p!.migrated).toBe(false);
  });

  it("reads the demonstration pool, which graduated", () => {
    const p = decodeDbcPool(DEMO.address, DEMO.owner, bytes(DEMO.data));
    expect(p!.config).toBe(SCRIP_CONFIGS.qqqxDemonstration);
    expect(p!.activationUnix).toBe(1791607156); // 10 Oct 2026 04:39:16 UTC
    expect(p!.migrated).toBe(true);
  });

  it("refuses another program's account and a layout it was never measured on", () => {
    expect(decodeDbcPool(PUBLIC.address, "TokenkegQfeZyiNwAJbNbGKPFXCWuBvf9Ss623VQ5DA", bytes(PUBLIC.data))).toBeNull();
    expect(decodeDbcPool(PUBLIC.address, PUBLIC.owner, bytes(PUBLIC.data).slice(0, 400))).toBeNull();
  });
});

describe("reading the launcher's own name", () => {
  it("reads name, symbol and link from Scrip's real launch instruction", () => {
    const args = launchArgs(b58decode(PUBLIC_LAUNCH.ixData, 4096)!);
    expect(args?.name).toBe("Nasdaqtest");
    expect(args?.symbol).toBe("NASDAQTEST");
    expect(args?.uri).toMatch(/^https:\/\//);
    expect(PUBLIC_LAUNCH.accounts).toContain(PUBLIC.address);
  });

  it("refuses data that is not a launch's arguments", () => {
    // a tag and one empty string, then nothing: cut off before the symbol
    expect(launchArgs(new Uint8Array(12))).toBeNull();
    expect(launchArgs(new Uint8Array([0, 0, 0, 0, 0, 0, 0, 0, 255, 255, 255, 255]))).toBeNull();
    expect(launchArgs(new Uint8Array(4))).toBeNull();
  });
});

describe("a Solana wallet's signature", () => {
  it("verifies over the exact message, and nothing else", () => {
    const k = keypair();
    const msg = launchClaimMessage(PUBLIC.address, PAYEE, TEST);
    const sig = k.sign(msg);
    expect(verifySolanaSignature(msg, sig, k.wallet)).toBe(true);
    expect(verifySolanaSignature(msg.replace(TEST, "another-test"), sig, k.wallet)).toBe(false);
    expect(verifySolanaSignature(msg, sig, keypair().wallet)).toBe(false);
    expect(verifySolanaSignature(msg, "not-a-signature", k.wallet)).toBe(false);
  });
});

describe("checking a launch", () => {
  const k = keypair();
  const live = JOB_LIVE + 3600;
  const good = poolBytes({ creator: k.wallet, liveAt: live });
  const accounts = { [PUBLIC.address]: { owner: DBC_PROGRAM, data: good } };
  const signed = answer(PUBLIC.address, k.wallet, k.sign(launchClaimMessage(PUBLIC.address, PAYEE, TEST)));
  const run = (note: string, r: SolanaReader = reader(accounts), extra: { notBefore?: number; now?: number } = {}) =>
    verifySolanaLaunch(CONTRACT, { evidenceUrl: `https://solscan.io/account/${PUBLIC.address}`, note, payee: PAYEE, testId: TEST, notBefore: extra.notBefore ?? JOB_LIVE }, { reader: r, now: extra.now ?? live + 60 });

  it("pays for a launch on the launchpad, after the job, signed by its creator", async () => {
    const c = await run(signed);
    expect(c.result.verified).toBe(true);
    expect(c.result.strength).toBe("deterministic");
    expect(c.launch?.creator).toBe(k.wallet);
    expect(c.launch?.address).toBe(PUBLIC.address);
  });

  it("carries the launcher's own name, and a failed read of it changes nothing", async () => {
    const withName: SolanaReader = { ...reader(accounts), launch: async () => ({ signature: "sig", blockTime: live, name: "Reading Club", symbol: "READ", uri: "https://example.com/m" }) };
    const named = await run(signed, withName);
    expect(named.result.verified).toBe(true);
    expect(named.token?.name).toBe("Reading Club");
    const broken: SolanaReader = { ...reader(accounts), launch: async () => { throw new Error("rpc down"); } };
    const unnamed = await run(signed, broken);
    expect(unnamed.result.verified).toBe(true);
    expect(unnamed.token).toBeNull();
  });

  it("finds the pool from the token's address too", async () => {
    const mint = decodeDbcPool(PUBLIC.address, DBC_PROGRAM, good)!.baseMint;
    const r = reader({ ...accounts, [mint]: { owner: "TokenkegQfeZyiNwAJbNbGKPFXCWuBvf9Ss623VQ5DA", data: new Uint8Array(82) } }, { [mint]: [PUBLIC.address] });
    const note = answer(mint, k.wallet, k.sign(launchClaimMessage(PUBLIC.address, PAYEE, TEST)));
    const c = await verifySolanaLaunch(CONTRACT, { evidenceUrl: null, note, payee: PAYEE, testId: TEST, notBefore: JOB_LIVE }, { reader: r, now: live + 60 });
    expect(c.result.verified).toBe(true);
  });

  it("takes a claim naming the token's address the launcher pasted, as the claim box signs it (the TROY answer)", async () => {
    const mint = decodeDbcPool(PUBLIC.address, DBC_PROGRAM, good)!.baseMint;
    const r = reader({ ...accounts, [mint]: { owner: "TokenkegQfeZyiNwAJbNbGKPFXCWuBvf9Ss623VQ5DA", data: new Uint8Array(82) } }, { [mint]: [PUBLIC.address] });
    const check = (note: string) => verifySolanaLaunch(CONTRACT, { evidenceUrl: `https://solscan.io/account/${mint}`, note, payee: PAYEE, testId: TEST, notBefore: JOB_LIVE }, { reader: r, now: live + 60 });
    const c = await check(answer(mint, k.wallet, k.sign(launchClaimMessage(mint, PAYEE, TEST))));
    expect(c.result.verified).toBe(true);
    expect(c.launch?.address).toBe(PUBLIC.address);
    // still bound to this payout wallet, this job and the launch's creator
    expect((await check(answer(mint, k.wallet, k.sign(launchClaimMessage(mint, "0x2222222222222222222222222222222222222222", TEST))))).result.verified).toBe(false);
    expect((await check(answer(mint, k.wallet, k.sign(launchClaimMessage(mint, PAYEE, "another-job"))))).result.verified).toBe(false);
    const stranger = keypair();
    expect((await check(answer(mint, k.wallet, stranger.sign(launchClaimMessage(mint, PAYEE, TEST))))).result.verified).toBe(false);
    // a claim naming some other token is not a claim on this launch
    const otherMint = keypair().wallet;
    expect((await check(answer(mint, k.wallet, k.sign(launchClaimMessage(otherMint, PAYEE, TEST))))).result.verified).toBe(false);
  });

  it("refuses a launch on the demonstration config, or anyone else's launchpad", async () => {
    const r = reader({ [PUBLIC.address]: { owner: DBC_PROGRAM, data: poolBytes({ creator: k.wallet, liveAt: live, config: SCRIP_CONFIGS.qqqxDemonstration }) } });
    const c = await run(signed, r);
    expect(c.result.verified).toBe(false);
    expect(c.result.publicDetail).toMatch(/launched somewhere else/);
  });

  it("refuses a launch from before the job went live", async () => {
    const r = reader({ [PUBLIC.address]: { owner: DBC_PROGRAM, data: poolBytes({ creator: k.wallet, liveAt: JOB_LIVE - 1 }) } });
    const c = await run(signed, r);
    expect(c.result.verified).toBe(false);
    expect(c.result.publicDetail).toMatch(/before this job opened/);
  });

  it("refuses an answer with no signature: anyone can copy a creator's address off the chain", async () => {
    const c = await run(`${LAUNCH_LINES.pool} ${PUBLIC.address}\n${LAUNCH_LINES.wallet} ${k.wallet}`);
    expect(c.result.verified).toBe(false);
    expect(c.result.publicDetail).toMatch(/sign Sage's message/);
  });

  it("refuses a signature made for another payout wallet or another job", async () => {
    const otherPayee = answer(PUBLIC.address, k.wallet, k.sign(launchClaimMessage(PUBLIC.address, "0x2222222222222222222222222222222222222222", TEST)));
    expect((await run(otherPayee)).result.verified).toBe(false);
    const otherJob = answer(PUBLIC.address, k.wallet, k.sign(launchClaimMessage(PUBLIC.address, PAYEE, "another-job")));
    expect((await run(otherJob)).result.verified).toBe(false);
  });

  it("refuses a signature from a wallet that did not launch the pool", async () => {
    const stranger = keypair();
    const c = await run(answer(PUBLIC.address, stranger.wallet, stranger.sign(launchClaimMessage(PUBLIC.address, PAYEE, TEST))));
    expect(c.result.verified).toBe(false);
    expect(c.result.publicDetail).toMatch(/didn't launch this pool/);
  });

  it("says so when the answer gives the launcher's own wallet where the launch goes (the DHOOM answer)", async () => {
    const note = answer(k.wallet, k.wallet, k.sign(launchClaimMessage(k.wallet, PAYEE, TEST)));
    const c = await verifySolanaLaunch(CONTRACT, { evidenceUrl: `https://solscan.io/account/${k.wallet}`, note, payee: PAYEE, testId: TEST, notBefore: JOB_LIVE }, { reader: reader(accounts), now: live + 60 });
    expect(c.result.verified).toBe(false);
    expect(c.result.publicDetail).toMatch(/gives your wallet's address where your launch's goes/);
  });

  it("refuses an address that is no launch at all", async () => {
    const c = await run(signed, reader({}));
    expect(c.result.verified).toBe(false);
    expect(c.result.publicDetail).toMatch(/isn't a launch/);
  });

  it("waits, and judges nothing, when Solana cannot be read", async () => {
    const down: SolanaReader = { account: async () => { throw new Error("503"); }, poolsOfMint: async () => [] };
    const c = await run(signed, down);
    expect(c.result.verified).toBe(false);
    expect(c.result.detail).toBe("rpc/parse hold");
  });

  it("refuses a pool that has not gone live yet", async () => {
    const r = reader({ [PUBLIC.address]: { owner: DBC_PROGRAM, data: poolBytes({ creator: k.wallet, liveAt: live + 86_400 }) } });
    const c = await run(signed, r, { now: live });
    expect(c.result.verified).toBe(false);
  });
});
