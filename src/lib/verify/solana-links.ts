import { solanaRpcUrl } from "./solana";

/**
 * ONE PERSON, ONE PLACE, READ FROM SOLANA (3 Dec 2026).
 *
 * A launch job pays per launch, one place per person. On the first one, two people tried for seven places
 * between them, each try from a new Google account, a new Metis wallet and a new launch wallet. Every answer
 * looked like a stranger's. Solana said otherwise: the launch wallets had paid each other. One had funded
 * another's first transaction; one had sent another 0.33 SOL in October; a third had sent a fourth 0.35 SOL a
 * year before the job. A wallet's own history says that, and no page or answer can change it.
 *
 * So a launch whose wallet sent SOL to, or got SOL from, another launch wallet already on the job is the same
 * person until the builder says otherwise. Only a DIRECT transfer counts:
 * - a shared funder is not a link: an exchange's hot wallet funds thousands of strangers (the one that funded
 *   an honest launcher on that job sent 1,000 transactions in 65 minutes);
 * - a spam airdrop is not a link: it lands in many wallets at once and takes from none of them;
 * - dust is not a link (`MIN_TRANSFER_LAMPORTS`).
 *
 * It reads one list of signatures per wallet and fetches only the transactions two wallets share. The wallets
 * compared are the creators Sage recorded for the job (`solana_launch_claims`), each of which signed its claim,
 * so nobody can point Sage at another person's wallet to get them held.
 */

/** Below this a "transfer" is dust (a spammer's 1 lamport), never a person paying a person. 0.00001 SOL. */
export const MIN_TRANSFER_LAMPORTS = 10_000;
/** A wallet's most recent signatures read (one RPC page). Older history is not searched. */
export const SIGNATURES_READ = 1_000;
/** The shared transactions opened per pair: two strangers rarely share any, and one transfer is enough. */
export const SHARED_OPENED_PER_PAIR = 12;

/** One transaction as the check needs it: who signed, and every account's lamports before and after. */
export interface ChainTx {
  signature: string;
  blockTime: number | null;
  /** the accounts in order: the message's keys, then any loaded from lookup tables (writable, then read-only) */
  keys: string[];
  /** how many of the first keys signed */
  signers: number;
  pre: number[];
  post: number[];
}

export interface Transfer {
  from: string;
  to: string;
  lamports: number;
  /** unix seconds, when Solana says */
  at: number | null;
  signature: string;
}

/** A plain SOL move between a and b in this transaction: one of them signed it and lost lamports, the other gained. */
export function transferBetween(tx: ChainTx, a: string, b: string): Transfer | null {
  const ia = tx.keys.indexOf(a);
  const ib = tx.keys.indexOf(b);
  const n = Math.min(tx.pre.length, tx.post.length);
  if (a === b || ia < 0 || ib < 0 || ia >= n || ib >= n) return null;
  const da = tx.post[ia] - tx.pre[ia];
  const db = tx.post[ib] - tx.pre[ib];
  const sent = (fromIdx: number, lost: number, got: number) => fromIdx < tx.signers && lost < 0 && got >= MIN_TRANSFER_LAMPORTS && got <= -lost;
  if (sent(ia, da, db)) return { from: a, to: b, lamports: db, at: tx.blockTime, signature: tx.signature };
  if (sent(ib, db, da)) return { from: b, to: a, lamports: da, at: tx.blockTime, signature: tx.signature };
  return null;
}

/** The two reads the check needs. Throws on a network failure, so the caller can hold and ask again. */
export interface LinkReader {
  signatures(address: string): Promise<string[]>;
  transaction(signature: string): Promise<ChainTx | null>;
}

export function linkReader(fetchImpl: typeof fetch = fetch, url: string = solanaRpcUrl()): LinkReader {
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
    async signatures(address) {
      const r = (await call("getSignaturesForAddress", [address, { limit: SIGNATURES_READ }])) as Array<{ signature: string }> | null;
      return (r ?? []).map((s) => s.signature);
    },
    async transaction(signature) {
      // measured 3 Dec 2026: Solana's public endpoint refuses some recent transactions unless version 1 is allowed
      const tx = (await call("getTransaction", [signature, { encoding: "json", maxSupportedTransactionVersion: 1 }])) as {
        blockTime?: number | null;
        transaction?: { message?: { accountKeys?: string[]; header?: { numRequiredSignatures?: number } } };
        meta?: { preBalances?: number[]; postBalances?: number[]; loadedAddresses?: { writable?: string[]; readonly?: string[] } } | null;
      } | null;
      if (!tx?.transaction?.message || !tx.meta) return null;
      const m = tx.transaction.message;
      return {
        signature,
        blockTime: tx.blockTime ?? null,
        keys: [...(m.accountKeys ?? []), ...(tx.meta.loadedAddresses?.writable ?? []), ...(tx.meta.loadedAddresses?.readonly ?? [])],
        signers: m.header?.numRequiredSignatures ?? 0,
        pre: tx.meta.preBalances ?? [],
        post: tx.meta.postBalances ?? [],
      };
    },
  };
}

export interface Launcher {
  creator: string;
  submissionId: string;
}

export interface LaunchLink {
  other: Launcher;
  transfer: Transfer;
}

/**
 * Every other launcher whose wallet moved SOL directly with `creator`'s, with the first transfer found. Throws when
 * Solana cannot be read: an unread chain is not a clean one.
 */
export async function launchLinks(creator: string, others: readonly Launcher[], reader: LinkReader): Promise<LaunchLink[]> {
  const rest = others.filter((o) => o.creator !== creator);
  if (rest.length === 0) return [];
  const mine = new Set(await reader.signatures(creator));
  const links: LaunchLink[] = [];
  for (const other of rest) {
    const shared = (await reader.signatures(other.creator)).filter((s) => mine.has(s)).slice(0, SHARED_OPENED_PER_PAIR);
    for (const signature of shared) {
      const tx = await reader.transaction(signature);
      const transfer = tx ? transferBetween(tx, creator, other.creator) : null;
      if (transfer) {
        links.push({ other, transfer });
        break;
      }
    }
  }
  return links;
}
