// @vitest-environment node
import { describe, expect, it } from "vitest";

import { randomBytes } from "node:crypto";

import { DBC_PROGRAM, decodeDbcPool, solanaReader } from "./solana";
import { b58encode } from "./solana-claim";
import { POOLS, SCRIP_CONFIGS } from "./solana.fixtures";

/**
 * THE REAL READER AGAINST SOLANA MAINNET (skipped unless SOLANA_LIVE=1). The unit tests use a stand-in reader; this
 * one proves the two JSON-RPC calls the check makes (an account, and a token's pools) read the chain as decoded.
 *   SOLANA_LIVE=1 npx vitest run src/lib/verify/solana.live.test.ts
 */
const live = process.env.SOLANA_LIVE === "1";

describe.skipIf(!live)("Solana, read live", () => {
  it("reads Scrip's public QQQx pool, and finds it again from its token", async () => {
    const reader = solanaReader();
    const acct = await reader.account(POOLS.scripPublicQqqx.address);
    expect(acct?.owner).toBe(DBC_PROGRAM);
    const pool = decodeDbcPool(POOLS.scripPublicQqqx.address, acct!.owner, acct!.data);
    expect(pool?.config).toBe(SCRIP_CONFIGS.qqqxPublic);
    expect(pool?.activationUnix).toBe(1793632044);
    const found = await reader.poolsOfMint(DBC_PROGRAM, pool!.baseMint);
    expect(found).toContain(POOLS.scripPublicQqqx.address);
    const launch = await reader.launch!(POOLS.scripPublicQqqx.address, DBC_PROGRAM);
    expect(launch?.name).toBe("Nasdaqtest");
    expect(launch?.symbol).toBe("NASDAQTEST");
  }, 30_000);

  it("answers null for an account that does not exist", async () => {
    // a fresh random key: no account lives there
    expect(await solanaReader().account(b58encode(randomBytes(32)))).toBeNull();
  }, 30_000);
});
