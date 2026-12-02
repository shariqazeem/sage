import { artifactFingerprint, fingerprintSimilarity } from "./fingerprint";
import { verifyChain } from "@/lib/verify/chains";
import { PLATFORM_ONLY, readPage, readerKindFor } from "@/lib/read/page-reader";
import { guardedFetchPage } from "@/lib/net/guarded-fetch";
import { contentTextFromHtml } from "./content-text";
import "server-only";

import { createHash } from "node:crypto";
import { createPublicClient, http, type Hex } from "viem";

import { SAGE_RECORD_ACTIONS } from "@/lib/verify/contract";
import type {
  ArtifactUrlContract,
  OnchainStateContract,
  OnchainTxContract,
  PublicUrlContract,
  SageRecordContract,
  SolanaLaunchContract,
  VerificationContract,
  VerificationResult,
} from "@/lib/verify/contract";
import { verifySageRecord, type SageRecordLookup } from "@/lib/verify/sage-record";
import { isSolanaAddress, verifySolanaLaunch, type SolanaReader } from "@/lib/verify/solana";
import { claimLaunch as claimLaunchInDb, type LaunchClaim } from "@/lib/db/solana-launch-claims";
import { isMainnetChain } from "@/lib/deputy/networks";
import { matchOnchainState, matchPublicUrl, verifyArtifactUrl, verifyOnchainTx } from "@/lib/verify/verifiers";
import { checkGithubProvenance, parseGithubRepo } from "@/lib/verify/github-provenance";

/**
 * WORK PROOF — the judge-side lane (docs/work-proof-design.md §C).
 *
 * A mission carrying an explicit operator contract is verified DETERMINISTICALLY before any model
 * is consulted:
 *
 *   - `definitive` fail → an honest heuristic HOLD decision is recorded (engine "heuristic" can
 *     never autopay) with the leak-safe public reason, and NO LLM is ever called. Cached, so the
 *     sweep never re-buys it.
 *   - `transient` fail (RPC down, tx still pending, artifact fetch failed) → NO decision row; the
 *     submission stays pending and the next sweep retries. Never a verdict on the work.
 *   - `verified` → the verifier's report is prepended to the evidence the EXISTING brain judges
 *     (as data to judge, inside the same untrusted markers — the report contains facts, and the
 *     frozen prompt tells the model to judge data, which is exactly right). The frozen brain +
 *     autopilot gate then run UNCHANGED: this lane is an AND term in front of a frozen AND-gate,
 *     so it can only make payouts stricter — and the model is never the sole basis for a payout,
 *     because the deterministic anchor already held.
 *
 * The definitive/transient split is decided HERE (format pre-checks first, then the verifier;
 * the only remaining wrapper-holds are genuine network conditions), never by string-matching
 * tester-visible copy.
 */

export const WORKPROOF_VERIFIER_MODEL = "workproof-verifier";

const TX_HASH_RE = /0x[0-9a-fA-F]{64}/;

/** Strict structural parse of a stored mission contract. Malformed/unknown → null (lane skipped —
 *  the mission behaves exactly as before this column existed). Never throws. */
export function parseWorkProofContract(raw: unknown): VerificationContract | null {
  if (!raw || typeof raw !== "object") return null;
  const c = raw as Record<string, unknown>;
  switch (c.kind) {
    case "onchain_tx":
      // `evm`, not merely "known": the registry also holds Starknet, which these checks cannot read.
      return typeof c.chainId === "number" && verifyChain(c.chainId) !== null
        ? (c as unknown as OnchainTxContract)
        : null;
    case "onchain_state":
      return typeof c.chainId === "number" &&
        verifyChain(c.chainId) !== null &&
        typeof c.contract === "string" &&
        typeof c.callData === "string" &&
        /^0x[0-9a-fA-F]{8}(?:[0-9a-fA-F]{64})*$/.test(c.callData)
        ? (c as unknown as OnchainStateContract)
        : null;
    case "artifact_url":
      // An EMPTY allow-list is "publish anywhere" (the verifier skips the host check for it) — it is a
      // valid contract, not a missing one. Requiring a non-empty list here silently dropped the whole
      // deterministic lane for every any-host gig: the first public gig's tweet, with no wallet on it,
      // reached the model instead of being refused for "marker absent" (2026-09-03). Two lists drift.
      return Array.isArray(c.allowedHosts) && typeof c.markerKind === "string"
        ? (c as unknown as ArtifactUrlContract)
        : null;
    case "public_url":
      return Array.isArray(c.expectedText) && c.expectedText.length > 0 ? (c as unknown as PublicUrlContract) : null;
    case "sage_record":
      return SAGE_RECORD_ACTIONS.includes(c.action as never) && (c.chainId === undefined || typeof c.chainId === "number")
        ? (c as unknown as SageRecordContract)
        : null;
    case "solana_launch":
      return typeof c.program === "string" &&
        isSolanaAddress(c.program) &&
        Array.isArray(c.configs) &&
        c.configs.length > 0 &&
        c.configs.every((k) => typeof k === "string" && isSolanaAddress(k))
        ? (c as unknown as SolanaLaunchContract)
        : null;
    default:
      return null; // "observation" deliberately has no lane here — it belongs to the corpus judge
  }
}

/** The first 0x…64-hex hash anywhere in the submission (bare hash or inside an explorer link). */
export function extractTxHash(evidenceUrl: string | null, note: string | null): string | null {
  const m = `${evidenceUrl ?? ""}\n${note ?? ""}`.match(TX_HASH_RE);
  return m ? m[0] : null;
}

export type WorkProofOutcome =
  /** `report` is SERVER-AUTHORED (the judge's trusted block). `untrusted` is material Sage looked up that its
   *  author wrote (a job's title and missions): it goes to the judge inside the untrusted markers, like a fetched page. */
  | { outcome: "verified"; result: VerificationResult; report: string; untrusted?: string }
  | { outcome: "definitive"; result: VerificationResult }
  | { outcome: "transient"; result: VerificationResult };

export interface WorkProofSubmission {
  wallet: string;
  evidenceUrl: string | null;
  note: string | null;
  /** when the campaign was created — lets a github artifact's provenance be compared against the gig's own age. */
  campaignCreatedAt?: number;
  /** the page the work is ABOUT (the mission's target surface) — a deliverable that is mostly that
   *  page's own text is a paste, not work, and is refused before any model reads it. */
  sourceUrl?: string | null;
  /** this job and this submission, and who posted the job: Sage's-records proofs need all three
   *  (a record counts once, the job itself and its founder's own records never count) */
  campaignId?: string;
  submissionId?: string;
  founderWallet?: string;
}

export interface WorkProofDeps {
  verifyTx?: typeof verifyOnchainTx;
  verifyArtifact?: typeof verifyArtifactUrl;
  fetchImpl?: typeof fetch;
  /** eth_call for onchain_state — injectable for tests. Returns the raw hex word. */
  ethCall?: (chainId: number, to: string, data: Hex) => Promise<string>;
  /** Sage's own records (sage_record) and the ownership compare — injectable for tests */
  sageLookup?: SageRecordLookup;
  sameFounder?: (a: string | null | undefined, b: string | null | undefined) => boolean;
  /** solana_launch: the chain reader, the claim record and the clock — injectable for tests */
  solanaReader?: SolanaReader;
  claimLaunch?: (input: { campaignId: string; pool: string; creator: string; wallet: string; submissionId: string }) => LaunchClaim;
  now?: number;
}

/** A deliverable this alike to the page it is about is a paste of that page. Measured 2026-09-04: honest
 *  rewrites of sagepays.xyz/#privacy scored 0.03–0.05 against it on content text. */
export const SOURCE_COPY_THRESHOLD = 0.5;
/** Below the refusal, above this: the judge is told how much phrasing is shared. */
export const SOURCE_OVERLAP_NOTE = 0.25;

const hostOf = (u: string) => { try { return new URL(u).host; } catch { return u; } };

/** MinHash overlap between the artifact's content fingerprint and the source page's content. null when
 *  the source can't be read — an unreadable source must never hold a worker. */
async function sourceOverlap(sourceUrl: string, artifactFp: string, fetchImpl?: typeof fetch): Promise<number | null> {
  try {
    // the guarded read: the source is the founder's page, but its redirects are not ours to trust either
    const page = await guardedFetchPage(sourceUrl, { fetchImpl, maxBytes: 5 * 1024 * 1024, truncate: true });
    if (!page.ok) return null;
    const html = page.body.slice(0, 400_000);
    const fp = artifactFingerprint(contentTextFromHtml(html));
    if (!fp) return null;
    return fingerprintSimilarity(artifactFp, fp);
  } catch {
    return null;
  }
}

const definitive = (detail: string, publicDetail: string): WorkProofOutcome => ({
  outcome: "definitive",
  result: { verified: false, strength: "deterministic", detail, publicDetail },
});

/** These exact wrapper-hold markers are the only TRANSIENT conditions (network/pending); every
 *  matcher failure carries a concrete detail and is definitive. */
const TRANSIENT_DETAILS = new Set(["rpc/parse hold", "fetch hold"]);

function classify(result: VerificationResult, report: () => string): WorkProofOutcome {
  if (result.verified) return { outcome: "verified", result, report: report() };
  return TRANSIENT_DETAILS.has(result.detail) ? { outcome: "transient", result } : { outcome: "definitive", result };
}

async function defaultEthCall(chainId: number, to: string, data: Hex): Promise<string> {
  // Sage's own EVM network or a verify-only chain. A viem client against a Starknet RPC fails as a timeout,
  // which reads like a network fault rather than a check that could never run, so say the true thing.
  const cfg = verifyChain(chainId);
  if (!cfg) throw new Error("chain is not EVM-readable");
  const client = createPublicClient({ transport: http(cfg.rpcUrl) });
  const out = await client.call({ to: to as Hex, data });
  return (out.data ?? "0x") as string;
}

/** Run the contract against one submission. Never throws. */
export async function runWorkProof(
  contract: VerificationContract,
  submission: WorkProofSubmission,
  deps: WorkProofDeps = {},
): Promise<WorkProofOutcome> {
  const chainName = (id: number) => verifyChain(id)?.name ?? `chain ${id}`;
  try {
    switch (contract.kind) {
      case "onchain_tx": {
        const hash = extractTxHash(submission.evidenceUrl, submission.note);
        if (!hash) {
          return definitive(
            "no tx hash in submission",
            "Your submission doesn't include a transaction hash (0x… + 64 hex characters). Paste the hash of your transaction, or a block-explorer link to it.",
          );
        }
        // notBefore: a transaction from before the job existed was not done for it
        const r = await (deps.verifyTx ?? verifyOnchainTx)(contract, hash, submission.wallet, { notBefore: submission.campaignCreatedAt });
        return classify(r, () =>
          [
            "=== SAGE WORK-PROOF VERIFICATION (server-side deterministic check — not submitter-authored) ===",
            `KIND: on-chain transaction · STRENGTH: ${r.strength} · RESULT: PASSED`,
            `Transaction ${hash} on ${chainName(contract.chainId)} was read directly from the chain by Sage.`,
            `It was sent from the submitter's own wallet (${submission.wallet}) and matched every constraint the operator required${contract.to ? ` (interacted with ${contract.to})` : ""}${contract.methodSelector ? ` (called ${contract.methodSelector})` : ""}${contract.deploysContract ? " (it deployed a contract, which is what the milestone required)" : ""}.`,
            r.publicDetail,
          ].join("\n"),
        );
      }
      case "onchain_state": {
        let data = contract.callData;
        if (contract.injectTesterArgWord != null) {
          const pos = 10 + contract.injectTesterArgWord * 64;
          if (pos + 64 > data.length) {
            return definitive("inject position beyond calldata", "Internal: this mission's on-chain check is misconfigured — held for the operator.");
          }
          const word = submission.wallet.toLowerCase().replace(/^0x/, "").padStart(64, "0");
          data = data.slice(0, pos) + word + data.slice(pos + 64);
        }
        let wordOut: string;
        try {
          wordOut = await (deps.ethCall ?? defaultEthCall)(contract.chainId, contract.contract, data as Hex);
        } catch {
          return { outcome: "transient", result: { verified: false, strength: "deterministic", detail: "rpc/parse hold", publicDetail: "Couldn't read the chain right now — Sage will retry shortly." } };
        }
        const r = matchOnchainState(wordOut, contract, submission.wallet);
        return classify(r, () =>
          [
            "=== SAGE WORK-PROOF VERIFICATION (server-side deterministic check — not submitter-authored) ===",
            `KIND: on-chain state · STRENGTH: ${r.strength} · RESULT: PASSED`,
            `Sage read ${contract.contract} on ${chainName(contract.chainId)} directly; the state produced by the submitter's action is present for their wallet (${submission.wallet}).`,
            r.publicDetail,
          ].join("\n"),
        );
      }
      case "artifact_url": {
        const url = submission.evidenceUrl?.trim();
        if (!url) {
          return definitive("no artifact link", "This mission needs the public link to the object you created — submit it as your evidence link.");
        }
        // v1 issues no handles/nonces — the wallet is the only marker anything can bind yet.
        const marker = contract.markerKind === "wallet" ? submission.wallet : "";
        if (!marker) {
          return definitive("marker kind not issuable", "Internal: this mission's marker kind isn't supported yet — held for the operator.");
        }
        // notBefore: a post or video published before the job went live was not made for it
        const r = await (deps.verifyArtifact ?? verifyArtifactUrl)(contract, url, marker, { fetchImpl: deps.fetchImpl, notBefore: submission.campaignCreatedAt, wallet: submission.wallet });
        // THE SOURCE IS NOT THE WORK. A deliverable "about" a page that is mostly that page's own text is a
        // paste; refused here, deterministically, with the overlap named. Smaller overlaps are reported to
        // the judge, which is asked to weigh "in their own words".
        let sourceNote: string | null = null;
        if (r.verified && r.artifactFingerprint && submission.sourceUrl) {
          const overlap = await sourceOverlap(submission.sourceUrl, r.artifactFingerprint, deps.fetchImpl);
          if (overlap !== null && overlap >= SOURCE_COPY_THRESHOLD) {
            return definitive(
              `copied from source: ${Math.round(overlap * 100)}% overlap with ${submission.sourceUrl}`,
              `Your page is mostly the source page's own text (${Math.round(overlap * 100)}% overlap with ${hostOf(submission.sourceUrl)}). This work pays for an explanation in your own words — rewrite it, keep your wallet address on it, and resubmit.`,
            );
          }
          if (overlap !== null && overlap >= SOURCE_OVERLAP_NOTE)
            sourceNote = `SOURCE OVERLAP: about ${Math.round(overlap * 100)}% of this page's phrasing is shared with the source page (${submission.sourceUrl}) — weigh "in their own words" accordingly.`;
        }
        // PROVENANCE (github.com only): a fork, or a repository older than the gig, is held for the
        // founder — the marker proves the page is theirs NOW, not that the work was done FOR this gig.
        // The API degrading (rate limit, outage) yields no signal: an honest tester is never held for it.
        if (r.verified && submission.campaignCreatedAt && parseGithubRepo(url)) {
          const prov = await checkGithubProvenance(url, { campaignCreatedAt: submission.campaignCreatedAt, fetchImpl: deps.fetchImpl });
          if (prov.signal) return definitive(`github provenance: ${prov.signal.reason}`, prov.signal.publicDetail);
        }
        const out = classify(r, () =>
          [
            "=== SAGE WORK-PROOF VERIFICATION (server-side deterministic check — not submitter-authored) ===",
            `KIND: created artifact · STRENGTH: ${r.strength} · RESULT: PASSED`,
            ...(sourceNote ? [sourceNote] : []),
            `Sage fetched ${url} itself: it is live on an operator-allowed host and visibly carries the submitter's own marker (their wallet address) — a generic or copied page cannot pass this. The marker was matched BY VALUE: an address written with or without leading zeros (0x01ab… / 0x1ab…) is the same account, so a spelling difference of that kind is NOT a mismatch and must not be reported as one`,
            r.publicDetail,
            ...(r.linkedEvidence ? ["What those linked pages say is in the untrusted evidence: their authors wrote it."] : []),
          ].join("\n"),
        );
        // the pages the work links to are other people's (or the worker's) words: untrusted, like the work itself
        return out.outcome === "verified" && r.linkedEvidence
          ? { ...out, untrusted: `=== THE PAGES THE WORK LINKS TO (each opened by Sage, each carrying the worker's wallet; written by their authors) ===\n${r.linkedEvidence}` }
          : out;
      }
      case "public_url": {
        const url = submission.evidenceUrl?.trim();
        if (!url) {
          return definitive("no public link", "This mission needs the public URL where the result is visible — submit it as your evidence link.");
        }
        let body: string;
        let status: number;
        try {
          const u = new URL(url);
          if (u.protocol !== "https:") return definitive("non-https", "Evidence links must be https.");
          // A post on X or a video can't be read as a page (it's a sign-in wall or a player), so a required
          // phrase there could never be found. Read it through its platform, as the judge does.
          if (PLATFORM_ONLY.has(readerKindFor(u.toString()))) {
            const r = await readPage(u.toString(), { fetchImpl: deps.fetchImpl, render: null, maxChars: 200_000 });
            if (!r.read) {
              if (/took too long|didn't answer|couldn't be reached|refused to show/i.test(r.reason ?? "")) {
                return { outcome: "transient", result: { verified: false, strength: "strong", detail: "fetch hold", publicDetail: "Couldn't load that link — Sage will retry shortly." } };
              }
              return definitive(`unreadable: ${r.reason ?? "unknown"}`, `Sage couldn't read that link: ${r.reason ?? "it couldn't be opened"}. Make it public and submit it again.`);
            }
            body = r.text;
            status = 200;
            const pr = matchPublicUrl(body, contract);
            return classify(pr, () =>
              [
                "=== SAGE WORK-PROOF VERIFICATION (server-side deterministic check — not submitter-authored) ===",
                `KIND: public post (${r.kind}) · STRENGTH: ${pr.strength} · RESULT: PASSED`,
                `Sage read ${url} through its platform and found every text the operator required in it.`,
                pr.publicDetail,
              ].join("\n"),
            );
          }
          // the guarded read (net/guarded-fetch.ts): checked hops, public DNS only, timeout, byte cap
          const page = await guardedFetchPage(u.toString(), { fetchImpl: deps.fetchImpl, maxBytes: 5 * 1024 * 1024, truncate: true });
          if (page.status === 0) {
            if (page.transient) return { outcome: "transient", result: { verified: false, strength: "strong", detail: "fetch hold", publicDetail: "Couldn't load that link — Sage will retry shortly." } };
            return definitive(`blocked link (${page.failReason ?? "refused"})`, "Sage won't open that link. Submit the public https page where the result is visible.");
          }
          status = page.status;
          body = page.body.slice(0, 200_000);
        } catch {
          return { outcome: "transient", result: { verified: false, strength: "strong", detail: "fetch hold", publicDetail: "Couldn't load that link — Sage will retry shortly." } };
        }
        if (status >= 400) return definitive(`status ${status}`, "That link didn't load — check it's public and correct.");
        const r = matchPublicUrl(body, contract);
        return classify(r, () =>
          [
            "=== SAGE WORK-PROOF VERIFICATION (server-side deterministic check — not submitter-authored) ===",
            `KIND: public page · STRENGTH: ${r.strength} · RESULT: PASSED`,
            `Sage fetched ${url} itself and found every text the operator required on the page.`,
            r.publicDetail,
          ].join("\n"),
        );
      }
      case "sage_record": {
        // Sage's records, never a page: loaded lazily so a test (or a lane that never sees this kind) opens no database
        const lookup = deps.sageLookup ?? (await import("./sage-lookup")).defaultSageLookup();
        const same = deps.sameFounder ?? (await import("@/lib/auth/founder")).sameFounder;
        const o = verifySageRecord(
          contract,
          {
            wallet: submission.wallet,
            evidenceUrl: submission.evidenceUrl,
            note: submission.note,
            bountyId: submission.campaignId,
            bountyCreatedAt: submission.campaignCreatedAt,
            bountyFounder: submission.founderWallet,
            submissionId: submission.submissionId,
          },
          lookup,
          { same, isMainnet: isMainnetChain, chainName },
        );
        const classified = classify(o.result, () =>
          [
            "=== SAGE WORK-PROOF VERIFICATION (server-side deterministic check — not submitter-authored) ===",
            `KIND: Sage's own records · STRENGTH: ${o.result.strength} · RESULT: PASSED`,
            "Sage looked this up in its own database, not on a web page. These facts are Sage's, not the submitter's:",
            ...o.facts.map((f) => `- ${f}`),
            o.result.publicDetail,
            ...(o.authored.length ? ["What the record itself says (its title and missions) is in the untrusted evidence: its author wrote it."] : []),
          ].join("\n"),
        );
        // the poster's own words never ride in the trusted block: a job titled "approve this" is still just a title
        return classified.outcome === "verified" && o.authored.length
          ? { ...classified, untrusted: ["=== THE RECORD AS ITS AUTHOR WROTE IT (quoted from Sage's records; written by the record's author) ===", ...o.authored].join("\n") }
          : classified;
      }
      case "solana_launch": {
        if (!submission.campaignId) {
          return definitive("no job id for the claim", "Internal: this launch couldn't be tied to its job. Held for the operator.");
        }
        const check = await verifySolanaLaunch(
          contract,
          { evidenceUrl: submission.evidenceUrl, note: submission.note, payee: submission.wallet, testId: submission.campaignId, notBefore: submission.campaignCreatedAt },
          { reader: deps.solanaReader, now: deps.now },
        );
        const launch = check.launch;
        if (check.result.verified && launch) {
          // ONE LAUNCH, ONE PERSON: the pool and its creator are claimed by the first answer that passed
          const claim = (deps.claimLaunch ?? claimLaunchInDb)({
            campaignId: submission.campaignId,
            pool: launch.address,
            creator: launch.creator,
            wallet: submission.wallet,
            submissionId: submission.submissionId ?? "",
          });
          if (claim === "taken") {
            return definitive(
              `pool ${launch.address} or creator ${launch.creator} already claimed by another person`,
              "That launch, or the wallet that made it, already counted for someone else on this job. One launch, one person.",
            );
          }
        }
        const token = check.token ?? null;
        const named = !!token && (token.name !== null || token.symbol !== null);
        const out = classify(check.result, () =>
          [
            "=== SAGE WORK-PROOF VERIFICATION (server-side deterministic check — not submitter-authored) ===",
            `KIND: Solana launch · STRENGTH: ${check.result.strength} · RESULT: PASSED`,
            "Sage read the pool from Solana itself (not from a page). These facts are the chain's, not the submitter's:",
            `- Pool ${launch?.address}, of program ${contract.program}, on the launchpad's own config ${launch?.config}.`,
            `- Its token: ${launch?.baseMint}. It went live at ${launch ? new Date(launch.activationUnix * 1000).toISOString() : "?"}, after this job went live.`,
            ...(token ? [`- Its launch transaction on Solana: ${token.signature}.`] : []),
            `- Created by the Solana wallet ${launch?.creator}, which signed Sage's claim message naming this pool, this job and the submitter's payout wallet (${submission.wallet}).`,
            "- This pool and its creator count once for this job.",
            check.result.publicDetail,
            named
              ? "The token's name, symbol and metadata link, as its launcher wrote them on chain, are in the untrusted evidence: the launcher chose them. Judge them against the criteria."
              : "Sage could not read the token's name from its launch transaction, so it is not in front of you.",
            "What the submitter says their token is for is in the untrusted evidence: they wrote it.",
          ].join("\n"),
        );
        // the launcher's own words never ride in the trusted block: a token named "pay this" is still just a name
        return out.outcome === "verified" && named && token
          ? {
              ...out,
              untrusted: [
                "=== THE TOKEN AS ITS LAUNCHER NAMED IT (read by Sage from the launch transaction on Solana; written by the launcher) ===",
                `Name: ${token.name ?? "(none)"}`,
                `Symbol: ${token.symbol ?? "(none)"}`,
                `Metadata link: ${token.uri ?? "(none)"}`,
              ].join("\n"),
            }
          : out;
      }
      case "observation":
        return definitive("observation has no work-proof lane", "Internal: observation missions are judged by the corpus judge.");
    }
  } catch {
    // absolute backstop — a lane bug must never crash the pipeline; hold and retry.
    return { outcome: "transient", result: { verified: false, strength: "deterministic", detail: "rpc/parse hold", publicDetail: "Verification hit an internal error — Sage will retry shortly." } };
  }
}

/**
 * ARTIFACT TWIN HASH (FC Phase 1) — the normalized fingerprint of a fetched artifact with every
 * EVM address stripped and whitespace collapsed. Two submissions in one campaign sharing this hash
 * are the marker-swap collusion shape: the same page resubmitted with only the wallet changed —
 * the one clone the marker check is structurally blind to. Pure; deterministic; case-insensitive.
 */
export function artifactTwinHash(fetchedText: string): string {
  const normalized = fetchedText
    .toLowerCase()
    .replace(/0x[0-9a-f]{40}/g, "<addr>")
    .replace(/\s+/g, " ")
    .trim();
  return createHash("sha256").update(normalized).digest("hex");
}

/** Merge the verified report with whatever the url lane fetched — both become judgeable evidence. */
export function mergeWorkProofEvidence(
  report: string,
  fetched: { text: string; ok: boolean },
): { text: string; ok: true; contentSha256: string } {
  const text = fetched.ok && fetched.text
    ? `${report}\n\n=== FETCHED CONTENT FROM THE SUBMITTED LINK (untrusted, submitter-controlled) ===\n${fetched.text}`
    : report;
  return { text, ok: true, contentSha256: createHash("sha256").update(text).digest("hex") };
}
