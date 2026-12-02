/**
 * THE VERIFICATION CONTRACT — how a mission's completion is checked.
 *
 * Per the verification-system spec (docs/verification-system.md): a mission is only ever generated
 * when its completion can be deterministically or strongly verified. The contract is what the judge
 * routes on. `onchain_*` and `artifact_url` need NO private corpus and NO model trust — the tester
 * does the real action with their own account/wallet and Sage checks the resulting artifact/state,
 * never the prose. That is the answer to "validate rough one-sentence proof": the words can be one
 * line; the artifact carries the proof.
 *
 * PURE TYPES ONLY — no I/O, no viem, no fetch. The verifiers (verifiers.ts) consume these.
 */

export type VerificationKind =
  | "onchain_tx" // a tx hash whose receipt matches a required shape (from/to/value/method/log)
  | "onchain_state" // contract read / balance / ownership at or after a block
  | "artifact_url" // a URL of a created object; live AND carries a tester-specific marker
  | "public_url" // reach a public URL, quote specific expected text (the existing url-verifiable lane)
  | "sage_record" // something the worker did ON Sage, looked up in Sage's own records (no page to read)
  | "solana_launch" // a token launched on a Solana bonding-curve launchpad, read from Solana and signed by its creator
  | "observation"; // a written account matched against Sage's own private eyes (the existing P16 judge)

/** How strongly a verified result was established — for the receipt and the autopay gate. */
export type VerificationStrength = "deterministic" | "strong" | "corpus";

/** An on-chain transaction the tester performed. Every present field must hold; absent fields are
 *  not checked. `from` is normally the tester's own wallet (bound at judge time, not stored here). */
export interface OnchainTxContract {
  kind: "onchain_tx";
  /**
   * THE FOUNDER CONFIRMS EACH ONE (Sage Bench r5, 5 Nov 2026). When the only real proof is the founder's own
   * judgment (a call happened, colours match the fabric, a delivery arrived), no submission pays without them:
   * the judge still writes its recommendation, and the work holds for the founder. Subtract-only.
   */
  founderConfirms?: boolean;
  chainId: number;
  /** the tester's action must land at this address (a DEX router, a factory, a recipient). */
  to?: string;
  /** minimum native value moved, in wei as a decimal string (a paid action). */
  minValueWei?: string;
  /** the call must invoke this 4-byte selector ("0x" + 8 hex) — a specific method. */
  methodSelector?: string;
  /** a log with this topic0 (event signature hash) must be emitted — proof the effect happened. */
  logTopic0?: string;
  /** if set, one of the emitted logs must come from this contract address. */
  logEmitter?: string;
  /**
   * The transaction must be a CONTRACT DEPLOYMENT by the recipient.
   *
   * The other constraints all name something that already exists — an address to call, a selector,
   * an event signature. A founder paying for a deployment has none of them by definition: the
   * contract does not exist until the work is done. Without this, "$35 when they deploy the
   * contract on-chain" could only compile as an on-chain contract with NO shape constraint, which
   * the schema correctly refuses (it would verify any transaction the recipient ever sent), so the
   * whole grant failed to compile. Measured by P-DIRECT, pd-grant-mixed-evidence-kinds.
   *
   * It is a real constraint, not a loophole: a deployment is a transaction with no `to` whose
   * receipt carries the created contract's address, and `from` is already bound to the recipient.
   */
  deploysContract?: boolean;
}

/** On-chain state the tester's action produced — ownership / balance / a created object. */
export interface OnchainStateContract {
  kind: "onchain_state";
  chainId: number;
  /** the contract to read. */
  contract: string;
  /** an eth_call: 4-byte selector + ABI-encoded args, "0x…". The tester's address is spliced in at
   *  judge time when `injectTesterArg` is set (e.g. balanceOf(tester) / ownerOf → tester). */
  callData: string;
  /** where in callData (32-byte word index) the tester's address is injected, if any. */
  injectTesterArgWord?: number;
  /** the returned 32-byte word must be ≥ this (uint) — e.g. balanceOf ≥ 1, tokens ≥ 1. */
  minUint?: string;
  /** the returned word must equal the tester's address (ownerOf === tester). */
  expectTesterAddress?: boolean;
}

/** A public, tester-specific object the action created (an agent page, a share link, an export). */
/** One network's share of the transactions a piece of work lists (a bridge has one per side). */
export interface TxRequirement {
  chainId: number;
  minTxs: number;
  to?: string[];
}

/**
 * LINKS LISTED IN THE WORK (6 Nov 2026). Work spread across many pages (posts on several platforms, listings,
 * pull requests in several repositories) is submitted as ONE doc or sheet that lists their links. Sage opens
 * each (up to MAX_LISTED_LINKS), on `hosts` when named: each must be readable and carry the worker's wallet,
 * and be posted after the job went live when it shows a time. At least `minLinks` must pass, and what they say
 * goes to the judge, so a criterion about the linked work is one the judge can check.
 */
export interface LinkRequirement {
  minLinks: number;
  hosts?: string[];
}

/** Every requirement a txProof states, whichever shape it was written in. */
export function txRequirements(p: TxRequirement | TxRequirement[] | undefined): TxRequirement[] {
  if (!p) return [];
  return (Array.isArray(p) ? p : [p]).filter((r) => r && Number.isInteger(r.chainId) && Number.isInteger(r.minTxs) && r.minTxs >= 1);
}

export interface ArtifactUrlContract {
  kind: "artifact_url";
  /**
   * TRANSACTIONS LISTED IN THE WORK (Sage Bench r5, 5 Nov 2026): a doc or sheet that lists transaction hashes,
   * each read on `chainId`. It must be sent from the worker's own wallet, have succeeded, have happened after
   * the job went live, and have gone to one of `to` when named. At least `minTxs` must pass. A pilot of N
   * payments or a list of testnet actions becomes proof Sage checks itself, instead of hashes typed into a doc.
   */
  txProof?: TxRequirement | TxRequirement[];
  /** links listed in the work, each opened and checked (see LinkRequirement) */
  linkProof?: LinkRequirement;
  /**
   * THE FOUNDER CONFIRMS EACH ONE (Sage Bench r5, 5 Nov 2026). When the only real proof is the founder's own
   * judgment (a call happened, colours match the fabric, a delivery arrived), no submission pays without them:
   * the judge still writes its recommendation, and the work holds for the founder. Subtract-only.
   */
  founderConfirms?: boolean;
  /** the artifact must live on one of these hosts (the product's domain / a known share host). */
  allowedHosts: string[];
  /** the artifact must carry a tester-specific marker so it is THEIRS, not a generic page:
   *  "wallet" → the tester's address appears; "handle" → a founder-issued handle; "nonce" → an
   *  issued per-submission nonce the tester must place in/at the artifact. */
  markerKind: "wallet" | "handle" | "nonce";
  /** specific text the artifact must also contain (belt-and-suspenders; optional). */
  mustContain?: string[];
  /** the least number of words of CONTENT (chrome removed) the artifact must carry — the effort bar
   *  for "write / explain / document" work, checked before any model reads it. */
  minWords?: number;
  /**
   * PLATFORM PROOFS (5 Nov 2026). The link is read through its platform's public door (read/page-reader.ts),
   * and these are checked deterministically, before any model reads it:
   * - prMerged: the link is a GitHub pull request that has been MERGED. The maintainer's merge is the
   *   strongest acceptance code work has;
   * - repo: "owner/name". The pull request, issue or file must be in this repository;
   * - minRows: a Google Sheet must have at least this many non-empty rows;
   * - minDurationSeconds: a video must run at least this long, when the platform reports a length;
   * - postedAfterStart: a post or video must be published after the job went live, when the platform
   *   reports a time.
   * The wallet marker still binds authorship. The worker puts their address where the platform shows it:
   * the doc, the sheet, the video description, the post, or the PR description.
   */
  prMerged?: boolean;
  repo?: string;
  minRows?: number;
  minDurationSeconds?: number;
  postedAfterStart?: boolean;
}

export interface PublicUrlContract {
  kind: "public_url";
  /**
   * THE FOUNDER CONFIRMS EACH ONE (Sage Bench r5, 5 Nov 2026). When the only real proof is the founder's own
   * judgment (a call happened, colours match the fabric, a delivery arrived), no submission pays without them:
   * the judge still writes its recommendation, and the work holds for the founder. Subtract-only.
   */
  founderConfirms?: boolean;
  /** expected text, each a verbatim substring of the fetched page (the existing url lane's rule). */
  expectedText: string[];
}

export interface ObservationContract {
  kind: "observation";
}

/** What a worker can have done on Sage itself, read from Sage's own records. */
export type SageRecordAction = "launched_job" | "was_paid";
export const SAGE_RECORD_ACTIONS: readonly SageRecordAction[] = ["launched_job", "was_paid"];

/**
 * SAGE'S OWN RECORDS (5 Nov 2026). Work done ON Sage is checked in Sage's own database, never by reading a
 * page. A founder asked to pay "whoever launches a job on sagepays.xyz", and the only proof that existed was
 * a link that must show the worker's wallet. A Sage job page never shows who posted it, so every honest
 * worker would have been refused. Sage knows who posted what, on which network, when, and whether it is
 * funded; it knows whom it paid, for what, and when.
 *   - launched_job: the worker posted a job on Sage from the account they submit with, it was funded (live,
 *     paused or fully paid out; never a draft or a stopped job), on a real network, after this job went live.
 *   - was_paid: Sage paid the worker, after this job went live, for verified work on another job.
 * The worker submits the link to their job (or their receipt); one record counts once.
 */
export interface SageRecordContract {
  kind: "sage_record";
  action: SageRecordAction;
  /** the network the record must be on; absent means any real network Sage runs on */
  chainId?: number;
  /** only their FIRST on Sage: no job launched (or payout received) before this one, on a real network */
  first?: boolean;
  /** the founder confirms each one before it pays (see OnchainTxContract.founderConfirms) */
  founderConfirms?: boolean;
}

/**
 * A LAUNCH ON A SOLANA LAUNCHPAD (2 Dec 2026). A builder pays people to launch a real token on their launchpad
 * (the first was the founder's own, Scrip Curve: Meteora Dynamic Bonding Curve pools on Scrip's configs).
 * The pool is read from Solana itself, never from a page: it must belong to `program`, sit on one of the
 * launchpad's own `configs`, have gone live after this job did, and its creator must sign Sage's claim message
 * (`solana-claim.ts`), because a creator's address can be copied off the chain by anyone. One pool and one
 * creator wallet count once per job.
 */
export interface SolanaLaunchContract {
  kind: "solana_launch";
  /** the bonding-curve program every pool must belong to */
  program: string;
  /** the launchpad's own pool configs; a pool on any other config is another launchpad's */
  configs: string[];
  /** the founder confirms each one before it pays (see OnchainTxContract.founderConfirms) */
  founderConfirms?: boolean;
}

export type VerificationContract =
  | OnchainTxContract
  | OnchainStateContract
  | ArtifactUrlContract
  | PublicUrlContract
  | SageRecordContract
  | SolanaLaunchContract
  | ObservationContract;

/** The outcome of checking one submission against one contract. */
export interface VerificationResult {
  verified: boolean;
  strength: VerificationStrength;
  /** SERVER-SIDE reason (audit) — may name the exact field that failed. */
  detail: string;
  /** leak-safe, tester/founder-readable one-liner — never an answer-key string. */
  publicDetail: string;
  /** artifact_url only: a MinHash fingerprint of the fetched artifact body with the submitter's
   *  marker stripped — lets the dedup layer recognise a COPIED deliverable across wallets without
   *  storing the page. Absent for other kinds and for bodies too short to fingerprint. */
  artifactFingerprint?: string | null;
  /** artifact_url with linkProof: what the listed pages say, for the judge's UNTRUSTED evidence (never its trusted report) */
  linkedEvidence?: string;
}

/** The verification strength a contract kind establishes when it verifies. */
export function strengthOf(kind: VerificationKind): VerificationStrength {
  switch (kind) {
    case "onchain_tx":
    case "onchain_state":
    case "sage_record":
    case "solana_launch":
      return "deterministic";
    case "artifact_url":
    case "public_url":
      return "strong";
    case "observation":
      return "corpus";
  }
}
