import "server-only";

import { createPublicKey, verify as verifySignature } from "node:crypto";

import type { SolanaLaunchContract, VerificationResult } from "./contract";
import { LAUNCH_LINES, WALLET_NOT_LAUNCH, b58decode, b58encode, isSolanaAddress, launchClaimMessage, parseLaunchEvidence } from "./solana-claim";

/**
 * SOLANA, READ DIRECTLY (2 Dec 2026). The check behind a `solana_launch` proof: Sage reads the pool from Solana
 * with two plain JSON-RPC calls, never from a launchpad's page, and pays only when every fact holds.
 *
 * A Meteora Dynamic Bonding Curve pool account (424 bytes, read from Meteora's own IDL and checked against
 * Scrip's two mainnet pools on 2 Dec 2026, where `activation_point` equalled each pool's creation transaction
 * to the second) keeps what the check needs at fixed places: its config at byte 72, its creator at 104, its
 * token at 136, the moment it went live at 296 (unix seconds on a launchpad that activates by time), and whether
 * it has graduated at 305.
 */

export const DBC_PROGRAM = "dbcij3LWUppWqq96dh6gJWwBifmcGfLSB5D4DuSMaqN";
/** The pool account's size in the layout above; any other size is a layout this check was never measured on. */
export const DBC_POOL_SIZE = 424;
const AT = { config: 72, creator: 104, baseMint: 136, activation: 296, migrated: 305 } as const;
const TOKEN_PROGRAMS = new Set(["TokenkegQfeZyiNwAJbNbGKPFXCWuBvf9Ss623VQ5DA", "TokenzQdBNbLqP5VEhdkAS6EPFLC1PHnBqCXEpPxuEb"]);
/** A launch "from the future" beyond this is not a launch this check understands. */
const CLOCK_SLACK_SECONDS = 600;

export interface DbcPool {
  address: string;
  config: string;
  creator: string;
  baseMint: string;
  /** unix seconds: when the pool went live */
  activationUnix: number;
  migrated: boolean;
}

/** The pool's launch, read from its first transaction: the launcher's own name, symbol and metadata link. */
export interface PoolLaunch {
  signature: string;
  blockTime: number | null;
  name: string | null;
  symbol: string | null;
  uri: string | null;
}

/**
 * A Dynamic Bonding Curve launch instruction's arguments: an 8-byte instruction tag, then the token's name, symbol
 * and metadata link as three length-prefixed strings. Null when the data is not that shape. Pure.
 */
export function launchArgs(data: Uint8Array): { name: string; symbol: string; uri: string } | null {
  const view = new DataView(data.buffer, data.byteOffset, data.byteLength);
  let at = 8;
  const out: string[] = [];
  for (let k = 0; k < 3; k++) {
    if (at + 4 > data.length) return null;
    const len = view.getUint32(at, true);
    at += 4;
    if (len > 300 || at + len > data.length) return null;
    try {
      out.push(new TextDecoder("utf-8", { fatal: true }).decode(data.subarray(at, at + len)));
    } catch {
      return null;
    }
    at += len;
  }
  return { name: out[0], symbol: out[1], uri: out[2] };
}

/** Decode a pool account. Null when it is not a pool of `program` in the measured layout. Pure. */
export function decodeDbcPool(address: string, owner: string, data: Uint8Array, program: string = DBC_PROGRAM): DbcPool | null {
  if (owner !== program || data.length !== DBC_POOL_SIZE) return null;
  const key = (at: number) => b58encode(data.subarray(at, at + 32));
  const view = new DataView(data.buffer, data.byteOffset, data.byteLength);
  return {
    address,
    config: key(AT.config),
    creator: key(AT.creator),
    baseMint: key(AT.baseMint),
    activationUnix: Number(view.getBigUint64(AT.activation, true)),
    migrated: data[AT.migrated] === 1,
  };
}

const SPKI_ED25519 = Buffer.from("302a300506032b6570032100", "hex");

/** An ed25519 signature by a Solana wallet over the exact UTF-8 bytes of `message`. Never throws. */
export function verifySolanaSignature(message: string, signatureB58: string, walletB58: string): boolean {
  try {
    const sig = b58decode(signatureB58);
    const pub = b58decode(walletB58);
    if (!sig || sig.length !== 64 || !pub || pub.length !== 32) return false;
    const key = createPublicKey({ key: Buffer.concat([SPKI_ED25519, Buffer.from(pub)]), format: "der", type: "spki" });
    return verifySignature(null, Buffer.from(message, "utf8"), key, Buffer.from(sig));
  } catch {
    return false;
  }
}

/** The two reads the check needs. An implementation throws on a network failure, never on "not found". */
export interface SolanaReader {
  account(address: string): Promise<{ owner: string; data: Uint8Array } | null>;
  /** pools of `program` whose token is `mint` */
  poolsOfMint(program: string, mint: string): Promise<string[]>;
  /** the pool's launch, from its first transaction (optional: a reader without it reports no name) */
  launch?(pool: string, program: string): Promise<PoolLaunch | null>;
}

/** The endpoint: SOLANA_RPC_URL (it may carry a provider key, so it is never logged), else Solana's public one. */
export function solanaRpcUrl(): string {
  return process.env.SOLANA_RPC_URL?.trim() || "https://api.mainnet-beta.solana.com";
}

export function solanaReader(fetchImpl: typeof fetch = fetch, url: string = solanaRpcUrl()): SolanaReader {
  const call = async (method: string, params: unknown[]): Promise<unknown> => {
    const res = await fetchImpl(url, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ jsonrpc: "2.0", id: 1, method, params }),
      signal: AbortSignal.timeout(10_000),
    });
    if (!res.ok) throw new Error(`solana rpc ${res.status}`);
    const json = (await res.json()) as { result?: unknown; error?: { message?: string } };
    if (json.error) throw new Error(`solana rpc: ${json.error.message ?? "error"}`);
    return json.result;
  };
  return {
    async account(address) {
      const r = (await call("getAccountInfo", [address, { encoding: "base64" }])) as { value: { owner: string; data: [string, string] } | null };
      if (!r?.value) return null;
      return { owner: r.value.owner, data: new Uint8Array(Buffer.from(r.value.data[0], "base64")) };
    },
    async poolsOfMint(program, mint) {
      const r = (await call("getProgramAccounts", [
        program,
        { encoding: "base64", dataSlice: { offset: 0, length: 0 }, filters: [{ dataSize: DBC_POOL_SIZE }, { memcmp: { offset: AT.baseMint, bytes: mint } }] },
      ])) as Array<{ pubkey: string }>;
      return (r ?? []).map((a) => a.pubkey);
    },
    async launch(pool, program) {
      // a pool's first transaction is its launch: walk its signatures back (a new pool has a handful)
      let before: string | undefined;
      let oldest: { signature: string; blockTime: number | null } | null = null;
      for (let page = 0; page < 5; page++) {
        const sigs = (await call("getSignaturesForAddress", [pool, { limit: 1000, ...(before ? { before } : {}) }])) as Array<{ signature: string; blockTime: number | null }>;
        if (!sigs?.length) break;
        oldest = sigs[sigs.length - 1];
        if (sigs.length < 1000) break;
        before = oldest.signature;
      }
      if (!oldest) return null;
      type Ix = { programId?: string; data?: string; accounts?: string[] };
      const tx = (await call("getTransaction", [oldest.signature, { encoding: "jsonParsed", maxSupportedTransactionVersion: 0 }])) as {
        blockTime?: number | null;
        transaction?: { message?: { instructions?: Ix[] } };
        meta?: { innerInstructions?: Array<{ instructions?: Ix[] }> };
      } | null;
      const all: Ix[] = [...(tx?.transaction?.message?.instructions ?? []), ...(tx?.meta?.innerInstructions ?? []).flatMap((i) => i.instructions ?? [])];
      for (const ix of all) {
        if (ix.programId !== program || !ix.data || !(ix.accounts ?? []).includes(pool)) continue;
        const bytes = b58decode(ix.data, 4096);
        const args = bytes ? launchArgs(bytes) : null;
        if (args) return { signature: oldest.signature, blockTime: tx?.blockTime ?? oldest.blockTime, ...args };
      }
      return { signature: oldest.signature, blockTime: tx?.blockTime ?? oldest.blockTime, name: null, symbol: null, uri: null };
    },
  };
}

export interface LaunchCheck {
  result: VerificationResult;
  /** the pool that passed, for the claim record and the judge's report */
  launch?: DbcPool;
  /** its launch transaction, and the name and symbol its launcher wrote (untrusted: the launcher chose them) */
  token?: PoolLaunch | null;
}

const refused = (detail: string, publicDetail: string): LaunchCheck => ({ result: { verified: false, strength: "deterministic", detail, publicDetail } });
const held = (): LaunchCheck => ({
  result: { verified: false, strength: "deterministic", detail: "rpc/parse hold", publicDetail: "Couldn't read Solana right now. Sage will check your launch again shortly." },
});

/**
 * Check one launch answer. `payee` is the wallet Sage pays (the claim names it), `testId` the job's id,
 * `notBefore` the moment the job went live. Never throws.
 */
export async function verifySolanaLaunch(
  contract: SolanaLaunchContract,
  input: { evidenceUrl: string | null; note: string | null; payee: string; testId: string; notBefore?: number },
  deps: { reader?: SolanaReader; now?: number } = {},
): Promise<LaunchCheck> {
  const reader = deps.reader ?? solanaReader();
  const now = deps.now ?? Math.floor(Date.now() / 1000);
  const ev = parseLaunchEvidence(input.evidenceUrl, input.note);
  if (ev.addresses.length === 0) {
    if (ev.wallet && (input.note ?? "").includes(`${LAUNCH_LINES.pool} ${ev.wallet}`)) {
      return refused("the launcher's wallet was given as the launch", `Your answer gives your wallet's address where your launch's goes. ${WALLET_NOT_LAUNCH}`);
    }
    return refused("no solana address", "Your answer doesn't name your launch. Paste your pool's address (or your token's) from the launchpad or a Solana explorer.");
  }

  let pool: DbcPool | null = null;
  try {
    for (const address of ev.addresses.slice(0, 4)) {
      const acct = await reader.account(address);
      if (!acct) continue;
      const asPool = decodeDbcPool(address, acct.owner, acct.data, contract.program);
      if (asPool) {
        pool = asPool;
        break;
      }
      if (TOKEN_PROGRAMS.has(acct.owner)) {
        // a token: find its pool on this launchpad's program, then read that pool like any other
        for (const p of await reader.poolsOfMint(contract.program, address)) {
          const pa = await reader.account(p);
          const decoded = pa ? decodeDbcPool(p, pa.owner, pa.data, contract.program) : null;
          if (decoded && contract.configs.includes(decoded.config)) {
            pool = decoded;
            break;
          }
          if (decoded && !pool) pool = decoded;
        }
        if (pool) break;
      }
    }
  } catch {
    return held();
  }

  if (!pool) {
    return refused("not a launchpad pool", "That address isn't a launch on this launchpad. Paste your pool's address (or your token's) exactly as the launchpad shows it.");
  }
  if (!contract.configs.includes(pool.config)) {
    return refused(`config ${pool.config} is not the launchpad's`, "That pool was launched somewhere else, not on this launchpad. Only a launch on this launchpad counts for this job.");
  }
  if (input.notBefore !== undefined && pool.activationUnix < input.notBefore) {
    return refused(
      `went live ${pool.activationUnix}, job went live ${input.notBefore}`,
      "That launch is from before this job opened. Only a launch made for this job counts.",
    );
  }
  if (pool.activationUnix > now + CLOCK_SLACK_SECONDS) {
    return refused(`activation ${pool.activationUnix} is in the future`, "That pool hasn't gone live yet. Submit it once it's live.");
  }
  if (!ev.signature) {
    return refused("no claim signature", "Prove the launch is yours: sign Sage's message with the Solana wallet you launched from, on the test page, then send again.");
  }
  if (ev.wallet && ev.wallet !== pool.creator) {
    return refused(
      `named ${ev.wallet}, creator ${pool.creator}`,
      "The wallet you signed with didn't launch this pool. Sign with the Solana wallet that launched it.",
    );
  }
  // The claim names the address the launcher pasted, which the claim box signs as it is: the pool's own, or
  // its token's, which is what most people copy (3 Dec 2026: an honest launch was held for signing its token's
  // address). Both name this one launch (the pool was found from its token), and only its creator can sign.
  const { address: poolAddress, baseMint, creator } = pool;
  const signature = ev.signature;
  const named = [poolAddress, baseMint];
  if (!named.some((a) => verifySolanaSignature(launchClaimMessage(a, input.payee, input.testId), signature, creator))) {
    return refused(
      "claim signature does not verify against the creator",
      "That signature isn't from the wallet that launched this pool, or it was made for another pool or payout wallet. Sign again on the test page with the wallet you launched from.",
    );
  }
  // the launcher's own name and symbol, for the judge to read as untrusted evidence; a failed read names nothing
  const token = reader.launch ? await reader.launch(pool.address, contract.program).catch(() => null) : null;
  return {
    launch: pool,
    token,
    result: {
      verified: true,
      strength: "deterministic",
      detail: `pool ${pool.address} config ${pool.config} creator ${pool.creator} live ${pool.activationUnix}`,
      publicDetail: "Your launch is confirmed on Solana: on this launchpad, made after the job opened, by the wallet that signed.",
    },
  };
}

export { isSolanaAddress };
