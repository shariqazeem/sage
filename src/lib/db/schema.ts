import { sql } from "drizzle-orm";
import {
  index,
  integer,
  real,
  sqliteTable,
  text,
  uniqueIndex, primaryKey } from "drizzle-orm/sqlite-core";
import type { StoredBrief } from "../deputy/brain-core";

/** Which rail settles a campaign's payouts. See `campaigns.settlementRail`. */
export type SettlementRail = "evm" | "starknet";
export type CampaignVisibility = "listed" | "unlisted";

/** The on-chain condition a campaign can auto-verify (condition_type = 'onchain'). */
export interface OnchainCheck {
  chainId: number;
  address: string;
  kind: "event" | "method";
  signature: string;
  minCount: number;
}

/** Which vault contract backs a campaign. Legacy rows = policy_v1; V2 = campaign_v2. */
/**
 * Which contract holds a campaign's budget.
 *
 * `sage_vault_starknet` is the Cairo vault: same guarantee as campaign_v2 — the founder owns it and
 * Sage can release a reward but never withdraw — on the rail where viem cannot reach.
 */
export type VaultKind = "policy_v1" | "campaign_v2" | "sage_vault_starknet";

/**
 * A mission's lifecycle within a campaign_v2 campaign.
 *   draft   — editable, not yet bound to a deployed/activated vault (cannot pay).
 *   active  — locked + live; economic fields (reward, cap, id hashes) are immutable.
 *   paused  — temporarily not accepting/paying, economics still frozen.
 *   closed  — terminal.
 * `lockedAt` records when the economics froze (set on the draft→active transition).
 */
export type MissionStatus = "draft" | "active" | "paused" | "closed";

/**
 * A reward campaign — a poster funds a vault and defines a task; participants
 * submit; approved submissions settle real USDC from the campaign's vault. This
 * is what turns Sage from a demo of one loop into a product other teams run.
 */
export const campaigns = sqliteTable("campaigns", {
  /** short public slug (nanoid) — used in /c/[slug]. */
  id: text("id").primaryKey(),
  title: text("title").notNull(),
  descriptionMd: text("description_md").notNull().default(""),
  /** the criteria the Deputy matches each submission against. */
  criteria: text("criteria", { mode: "json" })
    .$type<string[]>()
    .notNull()
    .default(sql`'[]'`),
  /** 'approval' (human signs off) | 'onchain' (autonomous, verified condition). */
  conditionType: text("condition_type").notNull().default("approval"),
  onchainCheck: text("onchain_check", { mode: "json" }).$type<OnchainCheck>(),
  /** reward per approved submission, in USDC base units (6dp). */
  rewardAmount: integer("reward_amount").notNull(),
  maxRecipients: integer("max_recipients").notNull().default(0),
  /** P18 Sybil cap: the most times ANY ONE wallet can be PAID across this whole campaign (across all
   *  its missions). Default 1 (max farming resistance — a fresh payout needs a fresh wallet); a founder
   *  raises it at launch when they want trusted testers doing several missions. Enforced in preflight. */
  perWalletPayoutCap: integer("per_wallet_cap").notNull().default(1),
  /** WORK PROOF — what this campaign pays for: product testing (default), milestone grants, or gig
   *  deliverables. Copy/labels only; no economic or settlement behavior keys off it. */
  kind: text("kind").$type<"testing" | "grant" | "gig">().notNull().default("testing"),
  /** WORK PROOF — optional recipient allowlist (lowercased wallets). Enforced at the SUBMIT route
   *  (application-level gate, documented honestly as such); caps/budget/replay stay vault-enforced.
   *  NULL ⇒ open participation, exactly as before. */
  allowlist: text("allowlist", { mode: "json" }).$type<string[] | null>(),
  /**
   * P16 PINNED PRIVATE ANSWER KEY — the distilled field-test observations (Sage's field-test corpus
   * MINUS every public plan/card string), for observation-mode verification. Pinned AT ATTACH, before
   * any tester sees a card, so it's an immutable snapshot like the mission plan + vault settings. Null
   * on legacy campaigns → they stay founder-approved (Step 0). The digest anchors the proof receipt.
   */
  privateCorpus: text("private_corpus", { mode: "json" }).$type<{ source: string; text: string }[]>(),
  /**
   * THE PRODUCT IS HELD FOR A SAFETY REVIEW (22 Nov 2026, `src/lib/safety/`). The host Sage's product screen
   * was unsure about, written when the test is recorded. While it is set the test is never public: not on
   * Earn, not shared on X or Telegram, not announced to the roster, and only the builder's own invited people
   * may answer. A person at Sage clears it (the column goes back to null). It never touches a payout: a
   * held test keeps paying the people already in it.
   */
  safetyHold: text("safety_hold"),
  privateCorpusDigest: text("private_corpus_digest"),
  /** distinct SOURCES in the pinned key — the campaign-eligibility signal (thin key → founder-only). */
  privateCorpusSources: integer("private_corpus_sources").notNull().default(0),
  /**
   * P23 — Sage's OWN exploration breadth, so the board can show "Sage explored this product itself:
   * N screens, M elements". Persisted at attach (+ re-pin) from the field-test summary — screens =
   * states/pages Sage reached, elements = distinct UI things it saw. 0 = unknown/not explored (hide it).
   */
  exploredScreens: integer("explored_screens").notNull().default(0),
  exploredElements: integer("explored_elements").notNull().default(0),
  vaultAddress: text("vault_address").notNull(),
  /**
   * The network this campaign settles on, by chainId. Default 59902 (Metis
   * Sepolia) so every existing campaign stays on testnet; 2345 = GOAT mainnet
   * (real USDC). Reads/writes resolve their network from this via the chain
   * registry (src/lib/deputy/networks.ts).
   */
  chainId: integer("chain_id").notNull().default(59902),
  /**
   * Which settlement rail pays this campaign out.
   *
   * `evm` — a founder-owned CampaignVault on GOAT or Metis, settled through settle-flow. Every
   * campaign that existed before this column.
   *
   * `starknet` — USDC paid directly from Sage's Starknet account. There is no per-campaign vault
   * to read, so it cannot go through settle-flow at all; that is why this is a rail selector and
   * not another `chainId`. Starknet's own chain id (SN_MAIN) also exceeds JavaScript's safe
   * integer range, so it could not live in the integer column even if the shapes matched.
   */
  settlementRail: text("settlement_rail").notNull().default("evm").$type<SettlementRail>(),
  posterWallet: text("poster_wallet").notNull(),
  /** true when Sage owns/operates the vault (sponsored campaigns). */
  ownerIsSage: integer("owner_is_sage", { mode: "boolean" })
    .notNull()
    .default(false),
  /** 'draft' | 'live' | 'paused' | 'completed'. */
  status: text("status").notNull().default("draft"),
  /**
   * The standing mandate. 'manual' (default): the poster confirms every payout.
   * 'autopilot': the Deputy auto-pays submissions its LLM brain verifies, inside
   * the vault's enforced policy. The vault still decides whether money can move.
   */
  autonomy: text("autonomy").$type<"manual" | "autopilot">().notNull().default("manual"),
  /** Autopilot pays only when the LLM confidence is >= this (0..1). */
  autopilotThreshold: real("autopilot_threshold").notNull().default(0.85),
  /**
   * Optional public Telegram chat the poster wants settle/blocked announces sent
   * to (outbound only — see src/lib/telegram). Null = no announce. It carries
   * only public campaign facts (title, amount, recipient, proof link); nothing
   * session-gated is ever posted to it.
   */
  announceChatId: text("announce_chat_id"),
  /**
   * A sandbox campaign exists ONLY to run the public "try to jailbreak the Deputy"
   * pipeline. It can NEVER settle: `settleSubmission` throws for it, the autonomy
   * pipeline early-returns before any spend, and its decisions are excluded from
   * the reputation + /agents stats. Payment is structurally unreachable, not just
   * unlikely.
   */
  sandbox: integer("sandbox", { mode: "boolean" }).notNull().default(false),
  /**
   * SAGE FOR TEAMS — who can find this campaign. `listed` is the public board; `unlisted` never
   * appears on /marketplace, the sitemap or the agent's mission list, and is reached only through
   * its own door (/c/<id>), which the founder shares. Settlements are settlements either way — the
   * explorer's completeness is untouched, and a Starknet campaign stays private in its DESTINATION
   * on top of being unlisted in its discovery. An allowlist can still narrow WHO gets paid.
   */
  visibility: text("visibility").notNull().default("listed").$type<CampaignVisibility>(),
  /**
   * THE FOUNDER'S OWN CURRENCY, kept beside the USD base that is the money. `currency` is ISO 4217;
   * `localTotal` is the number they typed; `rate` is units of currency per USD, stamped once at
   * composition from `rateSource` published at `rateAt`. NULL = priced in USD. Never used for
   * arithmetic after compile — it is what the receipt and the record say the obligation WAS.
   */
  currency: text("currency"),
  localTotal: real("local_total"),
  rate: real("rate"),
  rateSource: text("rate_source"),
  rateAt: integer("rate_at"),
  /** SAGE FOR TEAMS — the workspace this campaign was launched from (null for personal / legacy
   *  campaigns; a founder who owns a workspace is treated as launching into it). */
  workspaceId: text("workspace_id"),
  /** which vault contract backs this campaign — legacy rows default to policy_v1. */
  vaultKind: text("vault_kind").$type<VaultKind>().notNull().default("policy_v1"),
  /** V2: the on-chain campaign identity hash (bytes32 hex), else null. */
  campaignIdHash: text("campaign_id_hash"),
  /** V2: the immutable on-chain mission-plan digest (bytes32 hex), else null. */
  missionPlanDigest: text("mission_plan_digest"),
  /**
   * V2: the settlement token (ERC-20 address) the founder deployed the vault with,
   * recorded INDEPENDENTLY at campaign creation from the chain's configured token —
   * NEVER read back from the vault. The DB↔chain agreement compares this against the
   * vault's on-chain token so a vault created with the wrong token fails closed. Null
   * on V1 rows (V1 uses the vault's own policy token, unchanged).
   */
  settlementToken: text("settlement_token"),
  /** which DecisionCommitment version this campaign settles under (1 = V1, 2 = V2). */
  commitmentVersion: integer("commitment_version").notNull().default(1),
  /**
   * Phase 3 — the immutable VerificationPolicyV1 bound to this campaign's approved plan (one MissionProbeV1 per
   * action mission). NULL on every campaign that has no action-replay policy (byte-identical to before). This
   * is an ADDITIONAL off-chain restriction the payout action-replay (Phase 4) enforces; it can only REDUCE
   * settlement eligibility, never expand it. The on-chain budget/mission commitment is unchanged.
   */
  verificationPolicy: text("verification_policy", { mode: "json" }).$type<unknown>(),
  /** Phase 3 — sha256 of the bound policy (tamper check); recomputed at settlement, must match. */
  verificationPolicyDigest: text("verification_policy_digest"),
  /** Phase 3 (v2) — the attached policy version, the "autonomous payout requires coverage" marker, and the
   *  approved plan revision that supplied it. Write-once: only an approved current revision may attach, once. */
  verificationPolicyVersion: text("verification_policy_version"),
  verificationPolicyRequired: integer("verification_policy_required", { mode: "boolean" }).notNull().default(false),
  policySourceRevisionNumber: integer("policy_source_revision_number"),
  createdAt: integer("created_at").notNull(),
});

/**
 * A participant submission. Deduped two ways at the DB level: one submission per
 * (campaign, wallet) via the deterministic dedupe_key, and one per (campaign,
 * evidence_url) so the same proof can't be reused across wallets.
 */
export const submissions = sqliteTable(
  "submissions",
  {
    id: text("id").primaryKey(),
    campaignId: text("campaign_id")
      .notNull()
      .references(() => campaigns.id),
    wallet: text("wallet").notNull(),
    evidenceUrl: text("evidence_url"),
    note: text("note"),
    /** V2: the mission (bytes32 hex) this submission targets, else null (legacy). */
    missionIdHash: text("mission_id_hash"),
    /** V2: the MissionSpecV1 digest this submission was captured against (integrity anchor). */
    missionSpecDigest: text("mission_spec_digest"),
    /**
     * Uniqueness key: for a V2 mission submission this is mission-scoped
     * (keccak(missionIdHash + ':' + lowercased wallet)) so one wallet pays at most once
     * PER MISSION; for a V1 submission it is campaign-scoped. One column, one unique
     * index — V1 and V2 keys never collide, so V1 semantics are unchanged.
     */
    dedupeKey: text("dedupe_key").notNull(),
    /** 'pending' | 'approved' | 'rejected' | 'paid' | 'blocked'. */
    status: text("status").notNull().default("pending"),
    rejectReason: text("reject_reason"),
    /** settling/blocking tx hash once decided on-chain. */
    payoutTx: text("payout_tx"),
    /**
     * A payout escrowed behind a claim commitment instead of sent to an address — the private
     * rail. `claimSecret` IS the money: whoever holds it collects, which is what makes the
     * collection unlinkable. Readable only by the worker it belongs to, and cleared once the chain
     * shows the claim collected. `claimCommitment` is public — the on-chain key, and how Sage asks
     * whether a claim was collected without knowing the secret.
     */
    evidenceDedupeKey: text("evidence_dedupe_key"),
    claimSecret: text("claim_secret"),
    claimCommitment: text("claim_commitment"),
    claimEscrowTx: text("claim_escrow_tx"),
    decidedAt: integer("decided_at"),
    createdAt: integer("created_at").notNull(),
    /**
     * P20 retry-while-held: how many times this OBSERVATION submission has been judged (1..3). A held,
     * not-yet-final observation submission can be revised in place — the latest attempt SUPERSEDES (still
     * one row, one payout per wallet). createdAt stays the ORIGINAL time so causal near-dup is stable.
     */
    attempt: integer("attempt").notNull().default(1),
    /** Normalized content hash of the fetched work-proof artifact (addresses stripped, whitespace
     *  collapsed) — twins within a campaign are the marker-swap collusion shape. Nullable: only
     *  fetchable work-proof lanes set it. */
    artifactSha256: text("artifact_sha256"),
  },
  (t) => [
    uniqueIndex("sub_dedupe_unq").on(t.dedupeKey),
    index("sub_artifact_twin_idx").on(t.campaignId, t.artifactSha256),
    // NULL evidence_url rows don't collide (SQLite treats NULLs as distinct).
    /**
     * Unique only for evidence that DISTINGUISHES one tester from another. Null — and SQLite
     * allows many nulls here — when the evidence url is the mission's own target surface, because
     * a fixed-target mission sends every honest tester to the same page and the second one was
     * being refused for agreeing with the first.
     */
    uniqueIndex("sub_evidence_dedupe_unq").on(t.evidenceDedupeKey),
  ],
);


/**
 * WALLETLESS RECIPIENTS — the receiving side of the loop (move 2). One row per Telegram chat that
 * redeemed a recipient invite: Sage minted them a Privy server wallet (policy-less; the app is the
 * only signer, the key never leaves Privy — the same honest custody model as founder agent wallets,
 * stated in the compliance doc). Their chat is their account; USDC payouts land at `address`.
 */
export const recipientWallets = sqliteTable(
  "recipient_wallets",
  {
    chatId: text("chat_id").primaryKey(),
    privyWalletId: text("privy_wallet_id").notNull(),
    address: text("address").notNull(),
    createdAt: integer("created_at").notNull(),
  },
  (t) => [uniqueIndex("recipient_wallets_addr_unq").on(t.address)],
);
export type RecipientWallet = typeof recipientWallets.$inferSelect;

/**
 * One invite code = one invited person for one campaign, minted by that campaign's own founder
 * (`sage_invite_recipient`). Redemption is WRITE-ONCE: the first chat to open the t.me link binds
 * it; the same chat re-tapping is idempotent; a different chat is refused. On redemption the minted
 * wallet is APPENDED to the campaign's allowlist (an app-level gate, honestly documented as such).
 */
export const recipientInvites = sqliteTable(
  "recipient_invites",
  {
    code: text("code").primaryKey(),
    campaignId: text("campaign_id").notNull(),
    createdByWallet: text("created_by_wallet").notNull(),
    createdAt: integer("created_at").notNull(),
    redeemedChatId: text("redeemed_chat_id"),
    redeemedWallet: text("redeemed_wallet"),
    redeemedAt: integer("redeemed_at"),
  },
  (t) => [index("recipient_invites_campaign_idx").on(t.campaignId)],
);
export type RecipientInvite = typeof recipientInvites.$inferSelect;

/**
 * PEOPLE (6 Nov 2026): a job's own link for N people, on every plan (src/lib/people/seats.ts).
 *
 * The founder sends one link; each person who opens it and signs in (email or MetaMask) takes a seat, and
 * their wallet joins the job's named list, the same `allowlist` a founder can type by hand. No World ID,
 * because the founder vouches for their own people. No workspace membership, because the lasting team
 * (invites, roles) is still Pro. A link belongs to one job, or to a programme, whose every round admits
 * the same seat holders.
 */
export const jobLinks = sqliteTable(
  "job_links",
  {
    code: text("code").primaryKey(),
    campaignId: text("campaign_id"),
    programmeId: text("programme_id"),
    seats: integer("seats").notNull(),
    createdBy: text("created_by").notNull(),
    createdAt: integer("created_at").notNull(),
    revokedAt: integer("revoked_at"),
  },
  (t) => [index("job_links_campaign_idx").on(t.campaignId), index("job_links_programme_idx").on(t.programmeId)],
);
export type JobLink = typeof jobLinks.$inferSelect;

/** One seat = one person's wallet in one job or programme. The primary key is what makes a second seat
 *  for the same wallet impossible, whatever double taps or racing requests do. */
export const jobSeats = sqliteTable(
  "job_seats",
  {
    /** the campaign id, or the programme id, the seat admits to. */
    scopeId: text("scope_id").notNull(),
    wallet: text("wallet").notNull(),
    linkCode: text("link_code").notNull(),
    claimedAt: integer("claimed_at").notNull(),
    removedAt: integer("removed_at"),
  },
  (t) => [primaryKey({ columns: [t.scopeId, t.wallet] }), index("job_seats_link_idx").on(t.linkCode)],
);
export type JobSeat = typeof jobSeats.$inferSelect;

/**
 * TIME (6 Nov 2026): a programme is one approved job that Sage runs again every `everyDays`, for
 * `roundsTotal` rounds, for the same people (src/lib/programmes/). `spec` is the exact direct-campaign
 * input the founder approved; each round replays it, so no round ever carries an amount the founder did
 * not set. Every round launches from the founder's account through the same checks as the card.
 */
export const programmes = sqliteTable(
  "programmes",
  {
    id: text("id").primaryKey(),
    founderWallet: text("founder_wallet").notNull(),
    chainId: integer("chain_id").notNull(),
    title: text("title").notNull(),
    spec: text("spec", { mode: "json" }).notNull().$type<Record<string, unknown>>(),
    roundBudgetBase: integer("round_budget_base").notNull(),
    everyDays: integer("every_days").notNull(),
    roundsTotal: integer("rounds_total").notNull(),
    /** when the next round opens (unix seconds); null once every round has opened, or it stopped. */
    nextRoundAt: integer("next_round_at"),
    /** draft until round 1 is live; active while rounds remain; ended / stopped after. */
    status: text("status").notNull().$type<"draft" | "active" | "ended" | "stopped">(),
    createdAt: integer("created_at").notNull(),
    updatedAt: integer("updated_at").notNull(),
  },
  (t) => [index("programmes_due_idx").on(t.status, t.nextRoundAt)],
);
export type Programme = typeof programmes.$inferSelect;

/** One row per round, written BEFORE the round's money moves: the primary key is what makes opening the
 *  same round twice impossible, whatever retries, restarts or overlapping sweeps do. */
export const programmeRounds = sqliteTable(
  "programme_rounds",
  {
    programmeId: text("programme_id").notNull(),
    round: integer("round").notNull(),
    status: text("status").notNull().$type<"opening" | "live" | "failed" | "skipped">(),
    jobId: text("job_id"),
    campaignId: text("campaign_id"),
    attempts: integer("attempts").notNull().default(0),
    lastAttemptAt: integer("last_attempt_at"),
    /** why the last attempt did not open the round, in words the founder can act on. */
    error: text("error"),
    openedAt: integer("opened_at"),
    closedAt: integer("closed_at"),
    createdAt: integer("created_at").notNull(),
    updatedAt: integer("updated_at").notNull(),
  },
  (t) => [primaryKey({ columns: [t.programmeId, t.round] }), index("programme_rounds_campaign_idx").on(t.campaignId)],
);
export type ProgrammeRound = typeof programmeRounds.$inferSelect;

/**
 * MILESTONES (7 Nov 2026): the first moment one of Sage's numbers (`src/lib/numbers/sage-numbers.ts`)
 * reached a round figure — 100 payouts decided by the agent, the first team other than Sage — written
 * once, so the operator is told once. `key` is `<series>:<threshold>`; the `seeded` row marks the
 * figures already passed when this table arrived, recorded without a message.
 */
export const milestones = sqliteTable("milestones", {
  key: text("key").primaryKey(),
  series: text("series").notNull(),
  threshold: integer("threshold").notNull(),
  /** the count when Sage noticed it (a sweep can see a figure a little past the threshold). */
  value: integer("value").notNull(),
  reachedAt: integer("reached_at").notNull(),
  /** false for figures recorded silently when the table was first filled. */
  announced: integer("announced", { mode: "boolean" }).notNull().default(false),
});
export type Milestone = typeof milestones.$inferSelect;

/**
 * SAGE FOR TEAMS — the closed loop. An organization (a team, a program, a company) owns a workspace,
 * invites its people, launches work into it, and Sage verifies and pays inside limits. Membership is
 * chain-agnostic: a member key is a founder storage key (a wallet) or `tg:<chatId>` for someone who
 * joined from Telegram with a Sage-minted wallet; `address` is where they get paid.
 */
/** The plans (src/lib/plans/catalog.ts). A text column: adding a plan needs no migration. */
export type WorkspacePlan = "free" | "pro" | "team" | "programs";
export type WorkspaceRole = "owner" | "admin" | "member";

export const workspaces = sqliteTable(
  "workspaces",
  {
    id: text("id").primaryKey(),
    name: text("name").notNull(),
    slug: text("slug").notNull(),
    ownerKey: text("owner_key").notNull(),
    plan: text("plan").notNull().default("free").$type<WorkspacePlan>(),
    /** unix seconds the paid plan runs until; null = never paid. */
    planUntil: integer("plan_until"),
    /** renew the paid plan from the owner's Sage balance when it ends (on unless they turn it off). */
    autoRenew: integer("auto_renew", { mode: "boolean" }).notNull().default(true),
    /** the plan_until whose "renews soon" reminder was sent, so each period is reminded once. */
    renewRemindedFor: integer("renew_reminded_for"),
    createdAt: integer("created_at").notNull(),
    updatedAt: integer("updated_at").notNull(),
  },
  (t) => [uniqueIndex("workspaces_slug_unq").on(t.slug), index("workspaces_owner_idx").on(t.ownerKey)],
);
export type Workspace = typeof workspaces.$inferSelect;

export const workspaceMembers = sqliteTable(
  "workspace_members",
  {
    workspaceId: text("workspace_id").notNull(),
    memberKey: text("member_key").notNull(),
    address: text("address"),
    role: text("role").notNull().default("member").$type<WorkspaceRole>(),
    displayName: text("display_name"),
    invitedBy: text("invited_by"),
    joinedAt: integer("joined_at").notNull(),
  },
  (t) => [
    primaryKey({ columns: [t.workspaceId, t.memberKey] }),
    index("workspace_members_address_idx").on(t.address),
    index("workspace_members_member_idx").on(t.memberKey),
  ],
);
export type WorkspaceMember = typeof workspaceMembers.$inferSelect;

export const workspaceInvites = sqliteTable(
  "workspace_invites",
  {
    code: text("code").primaryKey(),
    workspaceId: text("workspace_id").notNull(),
    createdBy: text("created_by").notNull(),
    createdAt: integer("created_at").notNull(),
    maxUses: integer("max_uses").notNull().default(50),
    uses: integer("uses").notNull().default(0),
    revokedAt: integer("revoked_at"),
  },
  (t) => [index("workspace_invites_workspace_idx").on(t.workspaceId)],
);
export type WorkspaceInvite = typeof workspaceInvites.$inferSelect;

export const workspacePayments = sqliteTable(
  "workspace_payments",
  {
    txHash: text("tx_hash").primaryKey(),
    workspaceId: text("workspace_id").notNull(),
    chainId: integer("chain_id").notNull(),
    payer: text("payer").notNull(),
    amountBase: integer("amount_base").notNull(),
    paidAt: integer("paid_at").notNull(),
    planUntil: integer("plan_until").notNull(),
    /** the plan this payment bought (null on rows before 21 Oct 2026, which were all Pro). */
    plan: text("plan").$type<WorkspacePlan>(),
    /** when the period this payment covers began: the old end for a renewal, the moment of paying otherwise. */
    periodStart: integer("period_start"),
    /** how it was paid: from the Sage balance, from a wallet, or by the automatic renewal. */
    method: text("method").$type<PlanPaymentMethod>(),
  },
  (t) => [index("workspace_payments_workspace_idx").on(t.workspaceId)],
);
export type WorkspacePayment = typeof workspacePayments.$inferSelect;
export type PlanPaymentMethod = "balance" | "wallet" | "renewal";

/**
 * ONE RENEWAL PER WORKSPACE PER PERIOD END, EVER (21 Oct 2026). The automatic renewal claims this row
 * before any money moves; the primary key is what makes a second charge for the same month impossible,
 * whatever retries, restarts or overlapping sweeps do. `status` is charging → paid, or failed (retried,
 * at most every few hours, until the grace window closes).
 */
export const planRenewals = sqliteTable(
  "plan_renewals",
  {
    workspaceId: text("workspace_id").notNull(),
    /** the plan_until this renewal continues from. */
    periodEnd: integer("period_end").notNull(),
    plan: text("plan").notNull().$type<WorkspacePlan>(),
    status: text("status").notNull().$type<"charging" | "paid" | "failed">(),
    attempts: integer("attempts").notNull().default(0),
    lastAttemptAt: integer("last_attempt_at"),
    /** the USDC payment, once it is sent. */
    txHash: text("tx_hash"),
    /** the network fee Sage covered for this renewal, if it had to. */
    gasTxHash: text("gas_tx_hash"),
    /** why the last attempt did not go through, in words the owner can act on. */
    error: text("error"),
    createdAt: integer("created_at").notNull(),
    updatedAt: integer("updated_at").notNull(),
  },
  (t) => [primaryKey({ columns: [t.workspaceId, t.periodEnd] }), index("plan_renewals_status_idx").on(t.status)],
);
export type PlanRenewal = typeof planRenewals.$inferSelect;

/**
 * PROMO CODES (21 Oct 2026): giveaways that bring people in. A code gives FREE DAYS of a plan (nothing
 * is paid) or a PERCENT OFF the first payment (the server computes the discounted price; renewals are
 * full price). Created by the founder with scripts/promo.mjs, stored upper-case, limited by uses, an
 * expiry, and optionally to workspaces that never paid.
 */
export const promoCodes = sqliteTable("promo_codes", {
  code: text("code").primaryKey(),
  plan: text("plan").notNull().$type<WorkspacePlan>(),
  kind: text("kind").notNull().$type<"days" | "percent">(),
  days: integer("days"),
  percentOff: integer("percent_off"),
  /** null = unlimited. */
  maxUses: integer("max_uses"),
  uses: integer("uses").notNull().default(0),
  expiresAt: integer("expires_at"),
  /** only a workspace that has never paid for a plan may use it. */
  newOnly: integer("new_only", { mode: "boolean" }).notNull().default(false),
  /** who it is for, for the founder's own books; never shown to the person redeeming it. */
  note: text("note"),
  createdAt: integer("created_at").notNull(),
  disabledAt: integer("disabled_at"),
});
export type PromoCode = typeof promoCodes.$inferSelect;

/**
 * WHAT A FOUNDER TOLD SAGE ONCE (src/lib/launch/remembered.ts): one value per kind per workspace, the
 * latest answer winning. Only stable, non-secret facts (a repository, an invite link, a product or docs
 * URL); a contract address or anything secret is never stored.
 */
export const workspaceFacts = sqliteTable(
  "workspace_facts",
  {
    workspaceId: text("workspace_id").notNull(),
    kind: text("kind").notNull(),
    value: text("value").notNull(),
    updatedAt: integer("updated_at").notNull(),
  },
  (t) => [primaryKey({ columns: [t.workspaceId, t.kind] })],
);
export type WorkspaceFactRow = typeof workspaceFacts.$inferSelect;

/** One redemption per code per workspace, ever (the primary key). */
export const promoRedemptions = sqliteTable(
  "promo_redemptions",
  {
    code: text("code").notNull(),
    workspaceId: text("workspace_id").notNull(),
    founder: text("founder").notNull(),
    plan: text("plan").notNull().$type<WorkspacePlan>(),
    kind: text("kind").notNull().$type<"days" | "percent">(),
    daysGranted: integer("days_granted"),
    percentOff: integer("percent_off"),
    /** the discounted payment, for a percent code. */
    txHash: text("tx_hash"),
    planUntil: integer("plan_until"),
    redeemedAt: integer("redeemed_at").notNull(),
  },
  (t) => [primaryKey({ columns: [t.code, t.workspaceId] }), index("promo_redemptions_workspace_idx").on(t.workspaceId)],
);
export type PromoRedemption = typeof promoRedemptions.$inferSelect;

/** The real events that form a Deputy's work journal (§2d) — never fabricated. */
export type EventKind =
  | "campaign_created"
  | "submission_received"
  | "submission_approved"
  | "submission_rejected"
  | "vendor_queued"
  | "vendor_allowlisted"
  | "settled"
  | "blocked"
  | "revoked"
  | "decision_recorded"
  | "autopay_settled"
  | "autopay_held"
  /** the consolidation watch linked two wallets: a payout was forwarded to another submitter's wallet. */
  | "wallet_cluster"
  /** the agent approved the payout; it settles after the finalization window unless the watch revokes it. */
  | "autopay_approved"
  | "fee_settled"
  | "fee_pending"
  /** the never-arrives guard fired: a submission has waited past the silence bound without a
   *  resolution, whatever the cause. Not a verdict on the tester, a flag on us. */
  | "submission_stale"
  /** the lifecycle sense fired: live 48h with zero submissions — the founder was nudged ONCE. */
  | "campaign_quiet_nudge"
  /** the standing mandate reclaimed a board nobody came to; the money went back to the treasury. */
  | "operator_reclaimed"
  /** the agent launched this campaign itself, under a founder's standing mandate. */
  | "operator_launched"
  /** the roster was told about this work — recorded once per campaign, whether or not anyone was eligible. */
  | "work_announced"
  /** the builder flagged an approved answer inside the finalization window: not paid, the place reopens. */
  | "builder_flagged"
  /** the linked-launch watch found this answer's Solana launch wallet and another launch wallet on the job sending
   *  each other SOL: it waits for the builder, and an approval not yet paid goes back to the builder (launch-links.ts). */
  | "launch_linked"
  /** this answer and another on the job were sent from one browser with different wallets: it waits for the builder,
   *  and an approval not yet paid goes back to the builder (same-browser.ts). */
  | "same_browser";

/**
 * An append-only log of things that actually happened. Every row is emitted at
 * the moment its action occurs (a submission arrives, a spend settles on-chain),
 * so the journal is a replay of real work, not decoration.
 */
export const events = sqliteTable(
  "events",
  {
    id: text("id").primaryKey(),
    campaignId: text("campaign_id")
      .notNull()
      .references(() => campaigns.id),
    submissionId: text("submission_id"),
    kind: text("kind").$type<EventKind>().notNull(),
    /** a short human detail (a wallet, a reason) — already composed. */
    detail: text("detail"),
    /** on-chain tx for settled / blocked / vendor_queued / vendor_allowlisted. */
    txHash: text("tx_hash"),
    /** log index within the tx — set for chain-reconciled rows (idempotency). */
    logIndex: integer("log_index"),
    /** the vault an on-chain event was read from — set for chain-reconciled rows. */
    vaultAddress: text("vault_address"),
    /** reward in USDC base units (6dp) for settled / blocked. */
    amount: integer("amount"),
    /** SpendRejected.failedCheckIndex (1..6) for blocked. */
    failedCheckIndex: integer("failed_check_index"),
    createdAt: integer("created_at").notNull(),
  },
  (t) => [
    index("events_campaign_idx").on(t.campaignId, t.createdAt),
    // Chain-reconciled events dedupe by (tx, logIndex). App events leave both
    // NULL (SQLite treats NULLs as distinct), so they never collide here.
    uniqueIndex("events_chain_unq").on(t.txHash, t.logIndex),
  ],
);

/**
 * Per-vault reconciliation cursor: the last block whose vendor events have been
 * folded into the journal. Lets us read the chain incrementally instead of
 * rescanning from genesis on every page load.
 */
export const vaultCursors = sqliteTable("vault_cursors", {
  vaultAddress: text("vault_address").primaryKey(),
  lastBlock: integer("last_block").notNull().default(0),
});

/**
 * The Deputy's verification receipt for one submission — a verifiable record of
 * how the eligibility call was reached: which engine (llm | heuristic), which
 * model, the model's brief (criteria/fraud/recommendation/summary as json), the
 * sha256 of the evidence it read, latency and estimated cost. One per submission
 * (unique). Advisory only: the human still approves, and the vault still enforces.
 */
export const decisions = sqliteTable(
  "decisions",
  {
    id: text("id").primaryKey(),
    submissionId: text("submission_id")
      .notNull()
      .references(() => submissions.id),
    campaignId: text("campaign_id")
      .notNull()
      .references(() => campaigns.id),
    /** 'llm' | 'heuristic'. */
    engine: text("engine").notNull(),
    /** the model id when engine = 'llm', else null. */
    model: text("model"),
    /** the judgment (criteria / fraud / recommendation / reasonCode / summary) + the deciding provider. */
    brief: text("brief", { mode: "json" }).$type<StoredBrief>().notNull(),
    /**
     * P16 SHADOW LOG — the observation-mode "would-have-autopaid" record (counts + scalars only, never
     * a matched string), persisted on EVERY observation submission while OBSERVATION_AUTOPAY is off, so
     * the bar's N-values calibrate against real data before the flag is ever armed. Null on url-verifiable
     * decisions and legacy rows. Its shape is `ObservationShadow` (src/lib/deputy/observation-judge.ts).
     */
    observationShadow: text("observation_shadow", { mode: "json" }).$type<Record<string, unknown>>(),
    /** sha256 of the fetched evidence bytes (provenance), or null. */
    contentSha256: text("content_sha256"),
    /** artifact_url lanes only: MinHash fingerprint of the fetched artifact body (marker stripped), so a
     *  COPIED deliverable is recognised across wallets. Null elsewhere. See deputy/fingerprint.ts. */
    artifactFingerprint: text("artifact_fingerprint"),
    evidenceOk: integer("evidence_ok", { mode: "boolean" }).notNull().default(false),
    latencyMs: integer("latency_ms"),
    /** estimated USD cost of the LLM call (fraction of a cent), or null. */
    costUsd: real("cost_usd"),
    /** RAIL 1: the real GOAT x402 tx that paid for this verification, or null. */
    x402PaymentTx: text("x402_payment_tx"),
    /** RAIL 1 status: paid | live_fallback | not_configured | not_required | legacy_unknown (null on pre-model rows). */
    x402Status: text("x402_status"),
    /** sanitized failure reason code when status = live_fallback, else null. */
    x402Reason: text("x402_reason"),
    /** which DecisionCommitment version produced this decision (1 = V1, 2 = V2). */
    commitmentVersion: integer("commitment_version").notNull().default(1),
    /** V2: the mission (bytes32 hex) this decision authorized, else null. */
    missionIdHash: text("mission_id_hash"),
    /** V2: the MissionSpecV1 digest this decision judged against (integrity anchor). */
    missionSpecDigest: text("mission_spec_digest"),
    /** V2 recovery: the vault kind this decision settles under, else null (legacy = policy_v1). */
    vaultKind: text("vault_kind").$type<VaultKind>(),
    createdAt: integer("created_at").notNull(),
  },
  (t) => [uniqueIndex("decisions_submission_unq").on(t.submissionId)],
);

/**
 * RAIL 2 — the operator fee owed to the Sage merchant per settled payout. One row
 * per settle tx (unique). 'pending' until a REAL GOAT x402 payment lands (or
 * forever, honestly, until merchant creds arrive); 'settled' carries the real
 * paymentTx. Nothing here ever displays a fee that didn't move on-chain.
 */
export const fees = sqliteTable(
  "fees",
  {
    id: text("id").primaryKey(),
    /** the payout tx this fee follows. */
    settleTx: text("settle_tx").notNull(),
    campaignId: text("campaign_id"),
    submissionId: text("submission_id"),
    /** fee amount in USDC base units (6dp) — 0.1 USDC = 100000. */
    amountBase: integer("amount_base").notNull(),
    /** 'pending' | 'settled'. */
    status: text("status").notNull().default("pending"),
    /** the real GOAT x402 fee payment tx, set only when settled. */
    paymentTx: text("payment_tx"),
    orderId: text("order_id"),
    /**
     * How many times this fee has been attempted. It is part of the GOAT dappOrderId
     * (`fee-<id>-<attempt>`), because that id is unique-per-order at the facilitator: reusing one
     * after its order expires throws "order already exists" before the transfer is ever reached,
     * which stranded nine fees for a month.
     */
    attempts: integer("attempts").notNull().default(0),
    /** Why the last attempt failed. Overwritten in place, so the money path can never fail silently
     *  again without journalling a line every five minutes. */
    lastError: text("last_error"),
    createdAt: integer("created_at").notNull(),
  },
  (t) => [uniqueIndex("fees_settle_unq").on(t.settleTx)],
);

/**
 * THE CAMPAIGN LAUNCH FEE — the first thing Sage charges anyone but itself.
 *
 * Separate from `fees` on purpose. That table is per-payout, fires after settlement, and was only
 * just repaired after a month of silent failure; this one is per-campaign and fires at launch.
 * Different lifecycle, different payer, and no reason to route a new money path through code whose
 * bugs are still fresh.
 *
 * `payerAddress` + `selfFunded` keep the revenue figure honest: the operator funds seed campaigns
 * from their own wallets, and those fees are charged but are NOT revenue. A number that quietly
 * counts your own wallet is the kind of claim that gets checked.
 */
export const campaignFees = sqliteTable(
  "campaign_fees",
  {
    id: text("id").primaryKey(),
    campaignId: text("campaign_id"),
    inspectionId: text("inspection_id"),
    /** what the founder funded, USDC base units (6dp) — kept so the rate is auditable after the fact. */
    budgetBase: integer("budget_base").notNull(),
    /** the fee charged on it, USDC base units. */
    amountBase: integer("amount_base").notNull(),
    /** 'pending' | 'settled' | 'waived'. */
    status: text("status").notNull().default("pending"),
    paymentTx: text("payment_tx"),
    orderId: text("order_id"),
    payerAddress: text("payer_address"),
    /** true when the payer is one of the operator's own wallets: charged, never counted as revenue. */
    selfFunded: integer("self_funded", { mode: "boolean" }).notNull().default(false),
    /** part of the dappOrderId, for the same reason as `fees.attempts` — a reused id strands the fee. */
    attempts: integer("attempts").notNull().default(0),
    lastError: text("last_error"),
    createdAt: integer("created_at").notNull(),
  },
  (t) => [uniqueIndex("campaign_fees_campaign_unq").on(t.campaignId)],
);

export type CampaignFee = typeof campaignFees.$inferSelect;

/** The lifecycle of one durable settlement attempt. */
export type SettlementStatus =
  | "prepared" // row written, nothing signed or sent yet — safe to broadcast fresh
  | "broadcasting" // sender+nonce+calldata persisted; a tx MAY be in flight — AMBIGUOUS, never blind-resend
  | "broadcast" // the tx hash is durably known; read that tx, never re-send
  | "settled" // Settled event decoded — money moved
  | "rejected" // Rejected event decoded — a policy check blocked it
  | "failed"; // an unexpected error (RPC/revert) — resume via on-chain reconciliation, never blind-resend

/**
 * A crash-recoverable ledger of on-chain payout attempts. Exactly ONE row per
 * `payoutIntentHash` (unique) — the same key the vault consumes for replay
 * protection (check 7). The row is written BEFORE the tx is broadcast and its
 * `txHash` is persisted the instant the tx is sent, so a crash between broadcast
 * and receipt is recoverable: on resume we read that tx's receipt (or the vault's
 * `isIntentUsed`) instead of blind-resending. This table is the app-side twin of
 * the on-chain replay guard: the chain guarantees an intent settles at most once,
 * and this guarantees we always learn which way it went.
 */
export const settlementAttempts = sqliteTable(
  "settlement_attempts",
  {
    id: text("id").primaryKey(),
    /** The vault's replay-protected intent hash — the natural key (one attempt per intent). */
    payoutIntentHash: text("payout_intent_hash").notNull(),
    /** The decision digest this intent was derived from, or null for a legacy intent. */
    decisionDigest: text("decision_digest"),
    /** which DecisionCommitment version this attempt settles under (1 = V1, 2 = V2). */
    commitmentVersion: integer("commitment_version").notNull().default(1),
    /** V2: the mission (bytes32 hex) this payout targets, else null. */
    missionIdHash: text("mission_id_hash"),
    /** the vault kind this attempt settles against (policy_v1 | campaign_v2). */
    vaultKind: text("vault_kind").$type<VaultKind>().notNull().default("policy_v1"),
    submissionId: text("submission_id")
      .notNull()
      .references(() => submissions.id),
    campaignId: text("campaign_id")
      .notNull()
      .references(() => campaigns.id),
    chainId: integer("chain_id").notNull(),
    vaultAddress: text("vault_address").notNull(),
    recipient: text("recipient").notNull(),
    /** payout amount in USDC base units (6dp). */
    amountBase: integer("amount_base").notNull(),
    status: text("status").$type<SettlementStatus>().notNull().default("prepared"),
    /** the requestSpend tx — persisted the instant it is broadcast, before the receipt. */
    txHash: text("tx_hash"),
    /**
     * BROADCAST IDENTITY (V2) — persisted the instant we enter `broadcasting`, BEFORE
     * the tx is submitted, so a crash while the RPC may have accepted a tx is durable.
     * On recovery of an ambiguous broadcast we never blind-resend: we reconcile by the
     * intent's on-chain events, and only re-broadcast when the reserved `nonce` is
     * provably unused (no tx was accepted). Null on V1 attempts + pre-existing rows.
     */
    senderAddress: text("sender_address"),
    /** the operator nonce reserved for this broadcast (used-nonce ⟺ a tx was accepted). */
    broadcastNonce: integer("broadcast_nonce"),
    /** keccak256 of the exact requestPayout calldata (diagnostic + tamper check). */
    calldataHash: text("calldata_hash"),
    /** unix seconds the broadcast was attempted (staleness / operator triage). */
    broadcastAt: integer("broadcast_at"),
    /** SpendRejected.failedCheckIndex (1..7) when status = 'rejected'. */
    failedCheckIndex: integer("failed_check_index"),
    /** the last error string when status = 'failed' (diagnostics only). */
    lastError: text("last_error"),
    createdAt: integer("created_at").notNull(),
    updatedAt: integer("updated_at").notNull(),
  },
  (t) => [uniqueIndex("settlement_attempts_intent_unq").on(t.payoutIntentHash)],
);

/**
 * A mission within a campaign_v2 campaign — the founder-approved unit of paid work.
 * Its `missionIdHash` is the exact bytes32 the CampaignVault stores; `rewardAmount`
 * and `maxCompletions` mirror the immutable on-chain mission. The mission-generation
 * AI populates these in a later pass; for now the domain model + validated creation
 * exist so V2 can be exercised. Legacy (policy_v1) campaigns have no missions.
 */
export const missions = sqliteTable(
  "missions",
  {
    id: text("id").primaryKey(),
    campaignId: text("campaign_id")
      .notNull()
      .references(() => campaigns.id),
    /** stable public mission id (human-facing, stable across edits). */
    missionKey: text("mission_key").notNull(),
    /** the bytes32 (hex) mission id the CampaignVault enforces. */
    missionIdHash: text("mission_id_hash").notNull(),
    title: text("title").notNull(),
    descriptionMd: text("description_md").notNull().default(""),
    /** MissionSpecV1: a concise tester-facing objective. */
    objective: text("objective").notNull().default(""),
    /** MissionSpecV1: step-by-step instructions the tester follows. */
    instructions: text("instructions").notNull().default(""),
    /** MissionSpecV1: the target surface or URL the mission is performed against. */
    targetSurface: text("target_surface").notNull().default(""),
    /** ordered acceptance criteria. */
    criteria: text("criteria", { mode: "json" }).$type<string[]>().notNull().default(sql`'[]'`),
    /**
     * P16 verifiability class — a MONEY GATE, not just a label: "url-verifiable" work Sage can confirm
     * from a public URL + quoted text (auto-payable); "observation-based" work Sage can only judge
     * against its own private eyes (never auto-paid without OBSERVATION_AUTOPAY + a confident match —
     * held for the founder otherwise). Default is the SAFE side: an unclassified/legacy mission holds.
     */
    verifiabilityClass: text("verifiability_class").$type<"url-verifiable" | "observation-based">().notNull().default("observation-based"),
    /**
     * WHICH PINNED-KEY SOURCES PROVE WHICH CRITERION — the payout gate's contract, pinned with the
     * mission at attach so a settle can ask "was each criterion evidenced?" instead of counting hidden
     * details. Sources only (`state:<i>` / `page:<i>`), never observed text: this is stored beside the
     * campaign and must leak nothing a tester could read back as an answer. Null on legacy and
     * model-authored missions, which keep the flat bar exactly as before.
     */
    criterionEvidence: text("criterion_evidence", { mode: "json" }).$type<
      { criterionIndex: number; keySources: string[] }[] | null
    >(),
    /**
     * WORK PROOF — an explicit, operator-authored VerificationContract (src/lib/verify/contract.ts)
     * carried from the approved immutable plan revision (direct campaigns). NULL on model-authored
     * missions → exactly the pre-existing verifiability-class routing. When present, the judge runs
     * the deterministic verifier as a PRE-gate before any model is consulted; a failed contract can
     * never reach autopay. Shape is validated at authoring time (direct-campaign compiler), never
     * trusted from a model.
     */
    verificationContract: text("verification_contract", { mode: "json" }).$type<unknown>(),
    /** legacy single free-text evidence requirement (V1-era), or null. */
    evidenceRequirements: text("evidence_requirements"),
    /** MissionSpecV1: ordered evidence requirements. */
    evidenceList: text("evidence_list", { mode: "json" }).$type<string[]>().notNull().default(sql`'[]'`),
    /** exact reward in token base units (6dp) — mirrors the on-chain mission. */
    rewardAmount: integer("reward_amount").notNull(),
    /** the tranche in the founder's own currency, for display; `rewardAmount` is the money. */
    rewardLocal: real("reward_local"),
    /** max paid completions — mirrors the on-chain mission cap. */
    maxCompletions: integer("max_completions").notNull(),
    status: text("status").$type<MissionStatus>().notNull().default("active"),
    displayOrder: integer("display_order").notNull().default(0),
    /** the canonical MissionSpecV1 digest — the app-level integrity record of the prose. */
    specDigest: text("spec_digest"),
    /** the public mission id this mission is a revision of (a material edit → new mission). */
    revisionOf: text("revision_of"),
    /** unix seconds the mission plan was locked (economic fields become immutable). */
    lockedAt: integer("locked_at"),
    /** unix seconds the mission was closed, or null. */
    closedAt: integer("closed_at"),
    createdAt: integer("created_at").notNull(),
    updatedAt: integer("updated_at").notNull(),
  },
  (t) => [
    uniqueIndex("missions_campaign_key_unq").on(t.campaignId, t.missionKey),
    uniqueIndex("missions_campaign_hash_unq").on(t.campaignId, t.missionIdHash),
    index("missions_campaign_idx").on(t.campaignId, t.displayOrder),
  ],
);

export type Campaign = typeof campaigns.$inferSelect;
export type NewCampaign = typeof campaigns.$inferInsert;
export type Submission = typeof submissions.$inferSelect;
export type NewSubmission = typeof submissions.$inferInsert;
export type CampaignEvent = typeof events.$inferSelect;
export type NewCampaignEvent = typeof events.$inferInsert;
export type VaultCursor = typeof vaultCursors.$inferSelect;
export type NewVaultCursor = typeof vaultCursors.$inferInsert;
export type Decision = typeof decisions.$inferSelect;
export type NewDecision = typeof decisions.$inferInsert;
export type Fee = typeof fees.$inferSelect;
export type NewFee = typeof fees.$inferInsert;
export type SettlementAttempt = typeof settlementAttempts.$inferSelect;
export type NewSettlementAttempt = typeof settlementAttempts.$inferInsert;
export type Mission = typeof missions.$inferSelect;
export type NewMission = typeof missions.$inferInsert;

/**
 * A named advisory lock with an expiry — the singleton guard for the Deputy
 * sweep so overlapping cron ticks (or a cron + a dev watcher) don't run the
 * pipeline over the same submissions at once. Same shape idea as vault_cursors:
 * one row per lock name, stolen only once expired.
 */
export const locks = sqliteTable("locks", {
  name: text("name").primaryKey(),
  /** unix seconds until which the lock is held. */
  expiresAt: integer("expires_at").notNull(),
});

export type Lock = typeof locks.$inferSelect;

export type InspectionStatus =
  | "queued"
  | "fetching"
  | "field_test"
  | "mapping"
  | "analyzing"
  | "generating_missions"
  | "reviewing"
  | "ready"
  | "needs_input"
  | "failed"
  | "superseded";

/**
 * A durable founder-launch inspection job — Sage inspects a real product and generates
 * a product-specific mission plan. The status reflects REAL persisted work (updated as
 * the pipeline enters each stage), never a timer. Provenance is stored so an inspection
 * is reproducible; provider secrets + raw credentials are NEVER stored. `idempotencyKey`
 * makes a repeated create a no-op instead of a duplicate job/model run.
 */
export const inspectionJobs = sqliteTable(
  "inspection_jobs",
  {
    id: text("id").primaryKey(),
    /** the founder/session identity that owns this job. */
    founderWallet: text("founder_wallet").notNull(),
    /** The request-scoped idempotency authority: one founder TURN → one job. Holds the
     *  server-minted `planningRequestId` for new-schema rows (legacy rows hold the old
     *  content hash). A new turn with byte-identical url+goal+budget still gets a NEW id
     *  and a NEW job — it can never reuse an already-ready plan. */
    idempotencyKey: text("idempotency_key").notNull(),
    /** The server-minted, never-LLM-authored request id (named copy of idempotencyKey for
     *  new-schema rows). Threaded turn → approval so a notification/launch only presents a
     *  plan whose request id matches the originating founder turn. Nullable on legacy rows. */
    planningRequestId: text("planning_request_id"),
    /** The founder's TEST-ACCOUNT credentials, AES-256-GCM sealed (test-account-crypto.ts). Optional;
     *  used only to sign in to their own product during the field test. Never logged or returned. */
    testAccountSealed: text("test_account_sealed"),
    /** Versioned canonical structured digest binding (schemaVersion, surface, actor,
     *  planningRequestId, url, repo, goalDigest, budgetBase, tokenDecimals). Reusing a
     *  request id with a DIFFERENT payload fails closed as request_identity_mismatch. */
    requestCommitment: text("request_commitment"),
    /** Exact (non-lossy) integrity digest over the stored founder goal — NFC + CRLF→LF +
     *  boundary-trim only, never lowercased or whitespace-collapsed. `/Room/A` ≠ `/room/a`. */
    founderGoalDigest: text("founder_goal_digest"),
    /** The planner/inspector version at request mint time (MISSION_PROMPT_VERSION). */
    plannerVersion: text("planner_version"),
    /** Diagnostic-only content fingerprint (founder+url+budget+goal). NOT the idempotency
     *  authority — kept so "same content, different turn" occurrences are observable. */
    contentFingerprint: text("content_fingerprint"),
    status: text("status").$type<InspectionStatus>().notNull().default("queued"),
    /**
     * WHERE THIS BUILDER CAME FROM (28 Nov 2026): the first-touch tag their browser arrived with
     * (`?via=tiktok`, kept 30 days, `src/lib/site/via.ts`), or `x` / `telegram` when the test was started
     * from a tag on X or from the chat. Null when there was none. Read by `scripts/vm/growth.mjs` only.
     */
    via: text("via"),
    /** the public campaign id frozen for this plan (the DB id + slug on approval). */
    publicCampaignId: text("public_campaign_id").notNull(),
    /** normalized product URL. */
    productUrl: text("product_url").notNull(),
    repoUrl: text("repo_url"),
    goal: text("goal").notNull().default(""),
    targetUsers: text("target_users").notNull().default(""),
    totalBudgetBase: integer("total_budget_base").notNull(),
    tokenDecimals: integer("token_decimals").notNull().default(6),
    pagesInspected: integer("pages_inspected").notNull().default(0),
    repoFilesInspected: integer("repo_files_inspected").notNull().default(0),
    /** the canonical ProductMapV1 digest (hex), when mapped. */
    productMapDigest: text("product_map_digest"),
    model: text("model"),
    provider: text("provider"),
    promptVersion: text("prompt_version"),
    /** the current plan revision (each material edit bumps it). */
    revision: integer("revision").notNull().default(0),
    /** the whole LaunchResult (map + brain + allocation + plan), JSON. bigints→strings. */
    result: text("result", { mode: "json" }).$type<unknown>(),
    /** a sanitized failure reason (never a stack or secret). */
    failureReason: text("failure_reason"),
    retryCount: integer("retry_count").notNull().default(0),
    /** sha256 of the founder input + the produced plan (integrity/observability). */
    inputDigest: text("input_digest"),
    outputDigest: text("output_digest"),
    createdAt: integer("created_at").notNull(),
    updatedAt: integer("updated_at").notNull(),
  },
  (t) => [
    uniqueIndex("inspection_jobs_idem_unq").on(t.idempotencyKey),
    index("inspection_jobs_owner_idx").on(t.founderWallet, t.createdAt),
  ],
);

export type InspectionJob = typeof inspectionJobs.$inferSelect;
export type NewInspectionJob = typeof inspectionJobs.$inferInsert;

/**
 * A durable, immutable-once-approved plan revision. The generated plan is revision 1;
 * every founder edit / rebalance / regeneration creates a NEW revision (prior ones stay
 * readable). Exactly one revision may be the active APPROVED one. The full canonical
 * MissionPlanV1 snapshot lives in `planJson` (it already carries campaignIdHash,
 * missionIdHashes, specDigests, missionPlanDigest, and exact economics), so approval is
 * a transactional flag on an immutable snapshot — never a client boolean.
 */
export const planRevisions = sqliteTable(
  "plan_revisions",
  {
    id: text("id").primaryKey(),
    jobId: text("job_id").notNull().references(() => inspectionJobs.id),
    revisionNumber: integer("revision_number").notNull(),
    parentRevisionId: text("parent_revision_id"),
    authorWallet: text("author_wallet").notNull(),
    /** why this revision exists: "generated" | "edit" | "rebalance" | "regenerate". */
    reason: text("reason").notNull().default("generated"),
    productMapDigest: text("product_map_digest"),
    /** the complete canonical MissionPlanV1 snapshot (bigints as strings), JSON. */
    planJson: text("plan_json", { mode: "json" }).$type<unknown>().notNull(),
    budgetBase: integer("budget_base").notNull(),
    validationOk: integer("validation_ok", { mode: "boolean" }).notNull().default(true),
    campaignIdHash: text("campaign_id_hash").notNull(),
    missionPlanDigest: text("mission_plan_digest").notNull(),
    model: text("model"),
    provider: text("provider"),
    /** unix seconds this revision was approved (immutable thereafter), or null. */
    approvedAt: integer("approved_at"),
    approverWallet: text("approver_wallet"),
    /** the immutable approval record (canonical hashes + provenance), JSON, when approved. */
    approvalRecord: text("approval_record", { mode: "json" }).$type<unknown>(),
    /**
     * Phase 2 — the VerificationPolicyV2 bound to THIS revision (not sourced from mutable job.result at
     * approval). NULL when the plan has no action-replay policy. `verificationPolicyRequired` is the explicit
     * marker that autonomous payout MUST have complete replay coverage for this plan.
     */
    verificationPolicy: text("verification_policy", { mode: "json" }).$type<unknown>(),
    verificationPolicyDigest: text("verification_policy_digest"),
    verificationPolicyRequired: integer("verification_policy_required", { mode: "boolean" }).notNull().default(false),
    /** bounded grounded provenance bound to the revision (architect/critic models+providers+contract versions). */
    groundedProvenance: text("grounded_provenance", { mode: "json" }).$type<unknown>(),
    /** unix seconds this revision was superseded by a newer one, or null. */
    supersededAt: integer("superseded_at"),
    createdAt: integer("created_at").notNull(),
  },
  (t) => [
    uniqueIndex("plan_revisions_job_num_unq").on(t.jobId, t.revisionNumber),
    index("plan_revisions_job_idx").on(t.jobId, t.revisionNumber),
  ],
);

export type PlanRevision = typeof planRevisions.$inferSelect;
export type NewPlanRevision = typeof planRevisions.$inferInsert;

/**
 * A durable founder-vault deployment. Turns an APPROVED plan revision into a real, funded,
 * founder-owned CampaignVaultV2 through the product. It is the refresh-safe state of the
 * whole deploy flow: the `state` enum (see deployment-machine.ts) is the single source of
 * progress; the per-step tx hashes are WRITE-ONCE (a step with a hash is polled, never
 * re-broadcast); and once a vault exists on-chain a stall routes to `recovery_required`,
 * never a second deploy. The founder's wallet signs every tx — the server stores hashes +
 * the founder's EIP-712 claim signature, never a private key. Exactly one non-terminal
 * deployment may exist per (jobId, revisionId).
 */
export const deployments = sqliteTable(
  "deployments",
  {
    id: text("id").primaryKey(),
    jobId: text("job_id").notNull().references(() => inspectionJobs.id),
    /** the approved plan revision this deploys (immutable economic binding). */
    revisionId: text("revision_id").notNull().references(() => planRevisions.id),
    revisionNumber: integer("revision_number").notNull(),
    /** the claimed founder wallet (vault owner / msg.sender). */
    founderWallet: text("founder_wallet").notNull(),
    /** testnet only this pass — hard-asserted 59902. */
    chainId: integer("chain_id").notNull(),
    /** the durable state machine position. */
    state: text("state").notNull().default("prepared"),
    /** the frozen deploy parameters (addresses + limits), JSON. */
    settings: text("settings", { mode: "json" }).$type<unknown>().notNull(),
    /** the canonical identity this deployment is bound to (fail-closed at resume). */
    campaignIdHash: text("campaign_id_hash").notNull(),
    missionPlanDigest: text("mission_plan_digest").notNull(),
    calldataDigest: text("calldata_digest").notNull(),
    totalBudgetBase: integer("total_budget_base").notNull(),
    /** the CREATE2-predicted vault address (before deploy). */
    predictedVault: text("predicted_vault").notNull(),
    /** the ACTUAL vault address emitted by the create receipt (must equal predicted). */
    deployedVault: text("deployed_vault"),
    /** the founder's single-use EIP-712 claim nonce + signature (proof of ownership). */
    claimNonce: text("claim_nonce"),
    claimSignature: text("claim_signature"),
    /** write-once tx hashes — presence = "already broadcast, poll don't resend". */
    createTx: text("create_tx"),
    approveTx: text("approve_tx"),
    fundTx: text("fund_tx"),
    activateTx: text("activate_tx"),
    /** the campaign row id once the verified vault is atomically attached (=> live). */
    attachedCampaignId: text("attached_campaign_id"),
    /** a sanitized failure/recovery reason (never a stack or secret). */
    failureReason: text("failure_reason"),
    createdAt: integer("created_at").notNull(),
    updatedAt: integer("updated_at").notNull(),
  },
  (t) => [
    index("deployments_job_idx").on(t.jobId, t.createdAt),
    index("deployments_revision_idx").on(t.revisionId),
  ],
);

export type Deployment = typeof deployments.$inferSelect;
export type NewDeployment = typeof deployments.$inferInsert;

/**
 * A founder's agent-wallet binding — the state that lets the Telegram agent spend for them. Their
 * chat is linked (via SIWE) to a Privy server wallet the agent signs through, guarded by a standing
 * mandate (a Privy policy). One row per founder chat. The Privy wallet is the on-chain "founder
 * wallet": it owns + funds the campaigns it creates (msg.sender), exactly as the founder's browser
 * wallet does on the web app; the founder's real, SIWE-proven address is the only reclaim
 * destination the mandate allows.
 */
export const agentWallets = sqliteTable("agent_wallets", {
  /** the Telegram chat id — the founder's session key. */
  chatId: text("chat_id").primaryKey(),
  /** the founder's real wallet, proven via SIWE — the sole reclaim destination. */
  founderAddress: text("founder_address").notNull(),
  /** the Privy server wallet the agent signs through (msg.sender / vault owner). */
  privyWalletId: text("privy_wallet_id").notNull(),
  privyWalletAddress: text("privy_wallet_address").notNull(),
  /** the attached Privy policy id = the standing mandate. */
  policyId: text("policy_id").notNull(),
  /** max USDC (base units, 6dp) the agent may spend on a single campaign. */
  perCampaignCapBase: integer("per_campaign_cap_base").notNull(),
  chainId: integer("chain_id").notNull().default(2345),
  createdAt: integer("created_at").notNull(),
  updatedAt: integer("updated_at").notNull(),
});

/**
 * THE STANDING MANDATE — a founder's one-time instruction to the agent, and the ceilings it may not
 * argue with. Rows exist only for founders who armed it; `enabled` off means the treasury is a
 * wallet, not an operator. Amounts are USDC base units; the exposure share is basis points so no
 * float is ever stored. The pure rules that read this live in `src/lib/operator/policy.ts`.
 */
export const operatorMandates = sqliteTable("operator_mandates", {
  /** the founder's chain-agnostic storage key — one mandate per founder, either rail. */
  founderKey: text("founder_key").primaryKey(),
  /** the address as the founder signed in with — the storage key cannot be reversed into one. */
  founderAddress: text("founder_address").notNull(),
  enabled: integer("enabled").notNull().default(0),
  /** what the founder pointed the agent at, stated once. */
  productUrl: text("product_url"),
  goal: text("goal"),
  /**
   * THE FOUNDER'S STANDING INSTRUCTION, in their own words.
   *
   * An autonomous operator a founder cannot talk to is a machine they have to accept or switch off.
   * This is the third thing: steer it. It reaches the allocator as guidance and it steers WHICH
   * surface and WHAT KIND of work — it can never raise a ceiling, name an amount, or add a surface
   * the founder has not registered, because those are read from this row and from the chain, not
   * from prose.
   */
  instruction: text("instruction"),
  weeklyCapBase: integer("weekly_cap_base").notNull(),
  perCampaignCapBase: integer("per_campaign_cap_base").notNull(),
  reserveFloorBase: integer("reserve_floor_base").notNull().default(0),
  probeBase: integer("probe_base").notNull(),
  maxScale: integer("max_scale").notNull().default(3),
  maxConcurrent: integer("max_concurrent").notNull().default(3),
  maxExposureBps: integer("max_exposure_bps").notNull().default(6000),
  minSpacingMinutes: integer("min_spacing_minutes").notNull().default(90),
  stallAfterMinutes: integer("stall_after_minutes").notNull().default(2880),
  minCampaignBase: integer("min_campaign_base").notNull().default(1_000_000),
  /** How long a proposed move sits visible, and vetoable, before the agent commits it. */
  vetoWindowMinutes: integer("veto_window_minutes").notNull().default(20),
  createdAt: integer("created_at").notNull(),
  updatedAt: integer("updated_at").notNull(),
});

export type OperatorMandate = typeof operatorMandates.$inferSelect;

/**
 * Every commitment the agent made on its own, with the reason it gave BEFORE the money moved. This
 * is the founder's audit trail and the mandate's own memory: the weekly total and the spacing gap
 * are both read from here, so a launch that was decided but never deployed still counts against the
 * ceiling until it is resolved.
 */
export const operatorLaunches = sqliteTable(
  "operator_launches",
  {
    id: text("id").primaryKey(),
    founderKey: text("founder_key").notNull(),
    /** the inspection job the agent started to design this campaign. */
    jobId: text("job_id"),
    /** set once the campaign is actually deployed. */
    campaignId: text("campaign_id"),
    surface: text("surface"),
    /** the work the agent chose to buy, and the intent it will hand the mission brain. */
    kind: text("kind").$type<"testing" | "gig" | "grant">().notNull(),
    goal: text("goal").notNull(),
    /** whether a model chose this position or the deterministic rules did. */
    decidedBy: text("decided_by").$type<"llm" | "rules">().notNull().default("rules"),
    budgetBase: integer("budget_base").notNull(),
    /** the agent's stated reason, recorded before it committed anything. */
    reason: text("reason").notNull(),
    /** proposed → committed → launched, or vetoed | abandoned. A proposal is visible and arguable
     *  for its whole veto window: the founder can stop it or tell the agent to go now. */
    state: text("state").$type<"proposed" | "committed" | "launched" | "vetoed" | "abandoned">().notNull().default("proposed"),
    /** when the agent will act on this proposal unless the founder intervenes. */
    commitAt: integer("commit_at").notNull(),
    vetoReason: text("veto_reason"),
    createdAt: integer("created_at").notNull(),
    updatedAt: integer("updated_at").notNull(),
  },
  (t) => [index("operator_launches_founder_idx").on(t.founderKey, t.createdAt)],
);

export type OperatorLaunch = typeof operatorLaunches.$inferSelect;

export type AgentWallet = typeof agentWallets.$inferSelect;
export type NewAgentWallet = typeof agentWallets.$inferInsert;

/**
 * Durable per-chat memory for the Telegram concierge. The conversational agent used to keep history
 * only in-process, so any restart (a deploy) wiped a founder's thread mid-conversation — after which
 * a bare "launch" had no context and the model could wander (e.g. inspect a hallucinated URL).
 * Persisting the short rolling history here makes the agent survive restarts.
 */
/**
 * THE ROSTER — people who have done paid work and asked to be told when there is more.
 *
 * Sage had no way to reach a worker at all: a submitter was a wallet and a note, so every campaign
 * had to find its people from scratch and nobody ever came back. Measured on 2026-09-04: four of
 * fifty-four submitters ever worked twice. This is the channel, and it is opt-in only — a row exists
 * because someone asked for it, never because they were paid.
 */
/**
 * PROOF THAT A WALLET BELONGS TO A DISTINCT PERSON.
 *
 * The point is not the badge. A proof-of-personhood provider returns a NULLIFIER that is unique per
 * person per action, so the same human verifying from twelve wallets produces the SAME nullifier
 * twelve times. That is the one thing the twelve-wallet farm cannot fake, and it is why the
 * nullifier is indexed: a second wallet presenting a nullifier we have already seen is not a new
 * worker, it is the same worker, and the two wallets are linked on the spot.
 *
 * One row per (wallet, provider). The provider column exists so a second rail can be added without
 * a migration — the tier layer only asks whether a wallet has a verified person behind it.
 */
export const identityProofs = sqliteTable(
  "identity_proofs",
  {
    id: text("id").primaryKey(),
    /** the wallet in its minimal form — the same key the roster and the link table use. */
    walletKey: text("wallet_key").notNull(),
    wallet: text("wallet").notNull(),
    /** "worldid" today; the column is what makes a second provider a config change. */
    provider: text("provider").notNull(),
    /** unique per person per action. NEVER a name, a document, or anything that identifies them. */
    nullifier: text("nullifier").notNull(),
    /** the provider's own strength label, kept verbatim for the record page. */
    level: text("level"),
    verifiedAt: integer("verified_at").notNull(),
  },
  (t) => [
    uniqueIndex("identity_wallet_provider_unq").on(t.walletKey, t.provider),
    index("identity_nullifier_idx").on(t.provider, t.nullifier),
  ],
);

export type IdentityProof = typeof identityProofs.$inferSelect;

export const workAlerts = sqliteTable("work_alerts", {
  /** the worker's wallet in its minimal form — one row per person, either rail. */
  walletKey: text("wallet_key").primaryKey(),
  /** the wallet as they gave it, for display and for matching submissions. */
  wallet: text("wallet").notNull(),
  channel: text("channel").$type<"telegram">().notNull(),
  /** the Telegram chat id to send to. */
  target: text("target").notNull(),
  /** set when they asked to stop. A muted row is kept, so re-joining is one message, not a new identity. */
  mutedAt: integer("muted_at"),
  lastNotifiedAt: integer("last_notified_at"),
  notifyCount: integer("notify_count").notNull().default(0),
  createdAt: integer("created_at").notNull(),
  updatedAt: integer("updated_at").notNull(),
});

export type WorkAlert = typeof workAlerts.$inferSelect;

/**
 * A single-use token binding a wallet to whoever opens it in Telegram. Minted on the worker's own
 * board, spent by the bot's /start. Short-lived, because possession of the link is the only proof
 * that the person in the chat is the person who owns that wallet.
 */
export const alertTokens = sqliteTable("alert_tokens", {
  token: text("token").primaryKey(),
  wallet: text("wallet").notNull(),
  expiresAt: integer("expires_at").notNull(),
  usedAt: integer("used_at"),
  createdAt: integer("created_at").notNull(),
});

export type AlertToken = typeof alertTokens.$inferSelect;

export const conciergeChats = sqliteTable("concierge_chats", {
  /** the Telegram chat id. */
  chatId: text("chat_id").primaryKey(),
  /** the rolling ChatMessage[] history, JSON-encoded (already trimmed to the last N turns). */
  messagesJson: text("messages_json").notNull().default("[]"),
  updatedAt: integer("updated_at").notNull(),
});

export type ConciergeChat = typeof conciergeChats.$inferSelect;

/**
 * A prepared-but-unconfirmed withdrawal from a founder's agent wallet. `sage_request_withdrawal`
 * stores the exact amount + recipient here (server-side, NOT in the model's hands); a matching
 * `sage_confirm_withdrawal` consumes it EXACTLY ONCE and sends. Durable so a pm2 restart between
 * request and confirm no longer drops it. One pending per chat — a fresh request replaces the old.
 */
export const pendingWithdrawals = sqliteTable("pending_withdrawals", {
  chatId: text("chat_id").primaryKey(),
  /** USDC base units (6dp), bigint as string. */
  amountBase: text("amount_base").notNull(),
  toAddress: text("to_address").notNull(),
  /** unix seconds; a confirm after this is rejected as expired. */
  expiresAt: integer("expires_at").notNull(),
  /** one-shot guard: set true when confirmed so a retry can never double-send. */
  consumed: integer("consumed", { mode: "boolean" }).notNull().default(false),
  createdAt: integer("created_at").notNull(),
});

export type PendingWithdrawalRow = typeof pendingWithdrawals.$inferSelect;

/**
 * GAS STIPENDS — the operator covered a wallet's launch gas, once. A walletless founder who deposited
 * USDC for a plan should not have to find BTC dust; the stipend is sent only against USDC already
 * held, capped at the launch's own floor, and recorded here so no wallet is ever covered twice.
 */
export const gasStipends = sqliteTable("gas_stipends", {
  wallet: text("wallet").primaryKey(),
  chainId: integer("chain_id").notNull(),
  /** wei, bigint as string */
  amountWei: text("amount_wei").notNull(),
  txHash: text("tx_hash").notNull(),
  /** the USDC (base units) the wallet held for the plan when covered — the reason it qualified */
  budgetBase: text("budget_base").notNull(),
  createdAt: integer("created_at").notNull(),
});
export type GasStipendRow = typeof gasStipends.$inferSelect;

/**
 * Phase 5 — payout ACTION-REPLAY journal. One row per (submissionId, policyDigest, probeDigest): the
 * idempotency key. A COMPLETED row (completedAt set) is reused on a payout retry with the SAME digests; a
 * changed policy/probe is a different key → a fresh replay; an in-flight row (completedAt null) is an
 * ambiguous crash that must be reconciled (re-run — replay is read-only) before any settlement retry. Stores
 * only identifiers/digests + bounded outcome + timings — NEVER raw page text, screenshots, cookies, or prompts.
 * Replay never settles, so it can never cause a duplicate payout; the vault intentHash/CAS still guard money.
 */
export const payoutReplayJournal = sqliteTable(
  "payout_replay_journal",
  {
    id: text("id").primaryKey(),
    submissionId: text("submission_id").notNull(),
    policyDigest: text("policy_digest").notNull(),
    probeDigest: text("probe_digest").notNull(),
    /** "allow" | "hold" (the settlement-facing decision for this probe), or null while in-flight. */
    decision: text("decision"),
    /** bounded PayoutReplayCode; null while in-flight. */
    outcomeCode: text("outcome_code"),
    startedAt: integer("started_at").notNull(),
    completedAt: integer("completed_at"),
    latencyMs: integer("latency_ms"),
    attempt: integer("attempt").notNull().default(1),
    /** the probe/browser runner version (for cache invalidation across runner changes). */
    probeVersion: text("probe_version").notNull().default("mission-probe-v1"),
    /** P4 — the ACTIVE lease id. begin() mints a fresh runId; complete() CAS-updates only while it matches, so
     *  a superseded/late completion of an older run can never overwrite the current one. */
    runId: text("run_id"),
  },
  (t) => [uniqueIndex("prj_key_unq").on(t.submissionId, t.policyDigest, t.probeDigest)],
);

export type PayoutReplayJournalRow = typeof payoutReplayJournal.$inferSelect;

/**
 * One row per x402 authorization Sage has accepted as payment for a marketplace service.
 *
 * The nonce is the primary key because an EIP-3009 authorization is redeemable exactly once, so
 * accepting the same one twice would be serving paid work for free. The insert IS the claim: a
 * conflict means this authorization has already bought something.
 *
 * It doubles as the settlement ledger — each row holds a still-redeemable signed instrument, so if
 * a payment is ever not collected this is what says who owed what, for which call, and until when.
 */
export const x402Payments = sqliteTable(
  "x402_payments",
  {
    nonce: text("nonce").primaryKey(),
    tool: text("tool").notNull(),
    payer: text("payer").notNull(),
    payTo: text("pay_to").notNull(),
    /** minimal units of the asset, as a string — never a JS number. */
    amount: text("amount").notNull(),
    asset: text("asset").notNull(),
    chainId: integer("chain_id").notNull(),
    validBefore: integer("valid_before").notNull(),
    signature: text("signature").notNull(),
    authorizationJson: text("authorization_json").notNull(),
    createdAt: integer("created_at").notNull(),
    /** null until redeemed on-chain; the tx hash once it is. */
    settledTx: text("settled_tx"),
  },
  (t) => [index("x402_payments_created_idx").on(t.createdAt)],
);

export type X402PaymentRow = typeof x402Payments.$inferSelect;

/**
 * FOUNDER/TESTER FEEDBACK — the shortest path from "something felt wrong" to the operator's phone.
 *
 * Deliberately anonymous-first: no account, no required contact — the barrier to telling us a plan
 * read oddly must be one textarea. Rows are write-once from the public API and read by the operator
 * (Telegram notification + DB). `inspectionId` ties feedback to the exact plan being watched when
 * it was written, which is the difference between "the missions were confusing" and knowing WHICH
 * missions confused a real founder.
 */
export const feedback = sqliteTable(
  "feedback",
  {
    id: text("id").primaryKey(),
    /** the feedback itself — bounded at the API, never trusted as anything but text. */
    message: text("message").notNull(),
    /** optional reply-to the sender chose to leave (email / telegram / x handle). */
    contact: text("contact"),
    /** the app path it was left from (e.g. /launch/<id>), for context. */
    page: text("page"),
    /** the inspection being viewed when written, when the page was a plan. */
    inspectionId: text("inspection_id"),
    surface: text("surface").notNull(),
    createdAt: integer("created_at").notNull(),
  },
  (t) => [index("feedback_created_idx").on(t.createdAt)],
);

export type FeedbackRow = typeof feedback.$inferSelect;

/**
 * A worker's choice about whether their Verified Work Record shows amounts.
 *
 * NO ROW MEANS PUBLIC. Public receipts are the point of the record for grants and MSME capital —
 * a programme handing out money must be able to show where it went. Privacy is a worker's option,
 * for someone who would rather not carry a public income graph, and never a default imposed on the
 * people the record is meant to serve.
 */
/**
 * ONE BUSINESS, MANY RAILS — wallets a person has proven control of (each with its own sign-in)
 * linked into one credit file. A Caribbean seller paid on GOAT by one funder and on Starknet by
 * another is one business; without this she had two records and a lender saw half of each.
 * Undirected: stored once in canonical order (a < b); the closure is walked at read time.
 */
export const walletLinks = sqliteTable(
  "wallet_links",
  {
    walletA: text("wallet_a").notNull(),
    walletB: text("wallet_b").notNull(),
    createdAt: integer("created_at").notNull(),
    /**
     * WHY THIS LINK EXISTS — the difference between an accusation and a disclosure.
     *
     * `discovered`: the consolidation watch inferred it from on-chain behaviour. That is evidence
     * of wallet rotation and it flags.
     * `declared`: the person proved control of BOTH wallets (two live sessions) and asked to join
     * them. `personhood`: the same verified nullifier appeared on a second wallet.
     * Neither of those is an offence, and neither flags — being one person never was.
     */
    origin: text("origin", { enum: ["discovered", "declared", "personhood"] }).notNull().default("discovered"),
  },
  (t) => [primaryKey({ columns: [t.walletA, t.walletB] })],
);

export const recordPreferences = sqliteTable("record_preferences", {
  wallet: text("wallet").primaryKey(),
  amountsPrivate: integer("amounts_private", { mode: "boolean" }).notNull().default(false),
  updatedAt: integer("updated_at").notNull(),
});

export type RecordPreference = typeof recordPreferences.$inferSelect;

/**
 * CAPITAL IN — an advance against witnessed inflow. The transformation layer.
 *
 * Everything above this table is money going OUT on the founder's own decision. An advance is a
 * third party's capital (first lender: the Sage pot itself) moving against a record the same
 * system verified into existence — and repaid by the waterfall: each subsequent verified payout
 * escrows as TWO claim legs, the pot's repayment slice and the worker's remainder.
 *
 * The terms are the published arithmetic, stored so /record can show its work: capacity was
 * `multiple × verified 90-day inflow ÷ 3` (advanceCapacityUsd), and each payout routes at most
 * `waterfallBps/10000` of itself to repayment. Sage still scores nobody — a lender supplied the
 * multiple, and every number here is checkable against the formulas.
 *
 * ONE ACTIVE ADVANCE PER BORROWER (partial unique index in 0049): stacking advances against the
 * same inflow is how "cash-flow lending" becomes payday lending, and refusing that shape in the
 * schema is cheaper than refusing it in every code path.
 */
export const advances = sqliteTable(
  "advances",
  {
    id: text("id").primaryKey(),
    /** founderStorageKey form — chain-agnostic, like every other ownership key. */
    borrowerWallet: text("borrower_wallet").notNull(),
    principalBase: integer("principal_base").notNull(),
    /** the lender's multiple of monthly verified inflow — THEIR risk appetite, never Sage's score. */
    multiple: real("multiple").notNull(),
    /** at most this fraction of each verified payout routes to repayment. 10000 = all of it. */
    waterfallBps: integer("waterfall_bps").notNull(),
    /** where repayment legs belong — the pot's address, on the rail the borrower earns on. */
    potAddress: text("pot_address").notNull(),
    status: text("status").$type<"active" | "repaid" | "written_off">().notNull().default("active"),
    outstandingBase: integer("outstanding_base").notNull(),
    /** the disbursement is itself a claim link — the advance out is private-capable too. */
    disburseTx: text("disburse_tx"),
    disburseClaimCommitment: text("disburse_claim_commitment"),
    disburseClaimSecret: text("disburse_claim_secret"),
    createdAt: integer("created_at").notNull(),
    repaidAt: integer("repaid_at"),
    /** the rail the advance lives on: 1088 (Metis) since 26 Oct 2026; every earlier row was Starknet. */
    chainId: integer("chain_id").notNull().default(900_001),
  },
  (t) => [index("adv_borrower_idx").on(t.borrowerWallet)],
);

export type AdvanceRow = typeof advances.$inferSelect;

/** One row per payout that repaid part of an advance — the credit file's repayment history. */
export const advanceRepayments = sqliteTable(
  "advance_repayments",
  {
    id: text("id").primaryKey(),
    advanceId: text("advance_id").notNull(),
    /** the verified payout this slice came out of — the witnessed event, not a bank promise. */
    submissionId: text("submission_id").notNull(),
    amountBase: integer("amount_base").notNull(),
    /** Starknet only — the pot's leg: commitment on chain, secret held by the operator to collect later. */
    claimCommitment: text("claim_commitment"),
    claimSecret: text("claim_secret"),
    /** the transaction that moved this slice: an escrow on Starknet, the pot's transferFrom on Metis.
     *  Null for a payout whose share could not be collected (then `note` says why). */
    escrowTx: text("escrow_tx"),
    note: text("note"),
    createdAt: integer("created_at").notNull(),
  },
  (t) => [
    index("advrep_advance_idx").on(t.advanceId),
    // A payout splits ONCE. Two repayment rows from one submission would mean the waterfall ran
    // twice against the same money.
    uniqueIndex("advrep_submission_unq").on(t.submissionId),
  ],
);

export type AdvanceRepaymentRow = typeof advanceRepayments.$inferSelect;

/** The pot covered a borrower's one approval fee on Metis, once per wallet (drizzle/0066). */
export const advanceFeeTopups = sqliteTable("advance_fee_topups", {
  wallet: text("wallet").primaryKey(),
  chainId: integer("chain_id").notNull(),
  amountWei: text("amount_wei").notNull(),
  txHash: text("tx_hash").notNull(),
  createdAt: integer("created_at").notNull(),
});

/**
 * x402 ON METIS: where a Permit2 payment this facilitator settles stands (src/lib/x402/metis/).
 *
 * settling → a /settle call claimed the payment and has not signed a transaction yet;
 * pending   → the transaction is signed and recorded (tx_hash, tx_nonce), its outcome unknown;
 * settled   → mined, and its Transfer log is the payment: the one success this payment will ever get;
 * failed    → nothing moved (reverted, never mined, or expired); a later /settle may try again;
 * mismatch  → mined without the expected Transfer. Terminal, never retried.
 */
export type X402MetisSettlementStatus = "settling" | "pending" | "settled" | "failed" | "mismatch";

/**
 * One row per Permit2 payment, keyed by Permit2's own replay primitive (network:payer:nonce), so a
 * re-sent or re-encoded signature for the same payment lands on the same row. Every status change is
 * a compare-and-set on the previous status: of two concurrent settles of one payment, one broadcasts.
 */
export const x402MetisSettlements = sqliteTable(
  "x402_metis_settlements",
  {
    paymentKey: text("payment_key").primaryKey(),
    network: text("network").notNull(),
    payer: text("payer").notNull(),
    /** Permit2 nonce (uint256), decimal string */
    nonce: text("nonce").notNull(),
    asset: text("asset").notNull(),
    /** atomic units, decimal string */
    amount: text("amount").notNull(),
    payTo: text("pay_to").notNull(),
    /** Permit2 deadline (uint256 seconds), decimal string */
    deadline: text("deadline").notNull(),
    status: text("status").$type<X402MetisSettlementStatus>().notNull(),
    txHash: text("tx_hash"),
    /** the facilitator account nonce the settle transaction was signed with */
    txNonce: integer("tx_nonce"),
    errorReason: text("error_reason"),
    createdAt: integer("created_at").notNull(),
    updatedAt: integer("updated_at").notNull(),
  },
  (t) => [index("x402m_payer_idx").on(t.payer), index("x402m_status_idx").on(t.status)],
);

export type X402MetisSettlementRow = typeof x402MetisSettlements.$inferSelect;

/**
 * MOVES SAGE MADE INSIDE AN ACCOUNT, at the founder's request: a swap between USDC and METIS, or METIS
 * sent to an address (24 Oct 2026). The chain is still the record of what moved: every row carries its
 * transaction. It exists because a native METIS transfer leaves no log on Metis, so the account's
 * activity could not otherwise show a METIS leg at all. Amounts are base units as decimal strings
 * (USDC 6 dp, METIS 18 dp), never floats.
 */
export type AccountMoveKind = "swap" | "send";
export type AccountAsset = "usdc" | "metis";
export const accountMoves = sqliteTable(
  "account_moves",
  {
    id: text("id").primaryKey(),
    founder: text("founder").notNull(),
    wallet: text("wallet").notNull(),
    chainId: integer("chain_id").notNull(),
    kind: text("kind").$type<AccountMoveKind>().notNull(),
    assetIn: text("asset_in").$type<AccountAsset>().notNull(),
    amountIn: text("amount_in").notNull(),
    assetOut: text("asset_out").$type<AccountAsset>(),
    amountOut: text("amount_out"),
    /** where it went: the address a send went to, or the pool a swap went through */
    counterparty: text("counterparty").notNull(),
    txHash: text("tx_hash").notNull(),
    /** a swap's approval, when it needed one */
    approveTxHash: text("approve_tx_hash"),
    createdAt: integer("created_at").notNull(),
  },
  (t) => [index("account_moves_wallet_idx").on(t.wallet), index("account_moves_founder_idx").on(t.founder)],
);
export type AccountMove = typeof accountMoves.$inferSelect;

/**
 * CONNECT YOUR OWN AI AGENT (24 Oct 2026). A key a workspace owner mints for an agent they run (Claude,
 * Cursor, their own code). The agent acts AS the owner through Sage's MCP and Agent API, inside the
 * owner's plan and the account's mandate, and only with the scopes the owner ticked. Sage stores a
 * SHA-256 of the key, never the key: it is shown once. Revoking stamps `revoked_at`; the row stays for
 * the record of what the agent did.
 */
export type AgentKeyScope = "read" | "plan" | "launch";
export const agentKeys = sqliteTable(
  "agent_keys",
  {
    id: text("id").primaryKey(),
    workspaceId: text("workspace_id").notNull(),
    /** the owner the agent acts as (founder storage key) */
    founder: text("founder").notNull(),
    name: text("name").notNull(),
    /** the first characters of the key, to recognise it in a list */
    prefix: text("prefix").notNull(),
    keyHash: text("key_hash").notNull(),
    /** comma-separated AgentKeyScope */
    scopes: text("scopes").notNull(),
    createdAt: integer("created_at").notNull(),
    lastUsedAt: integer("last_used_at"),
    revokedAt: integer("revoked_at"),
  },
  (t) => [uniqueIndex("agent_keys_hash_idx").on(t.keyHash), index("agent_keys_workspace_idx").on(t.workspaceId)],
);
export type AgentKey = typeof agentKeys.$inferSelect;

/**
 * HOW A TEST IS SHARED (relaunch, 20 Nov 2026). The builder's own answers on the offer card: whether
 * Sage's X account posts the mission and the result, and whether the findings are public. No row means
 * nothing is posted and the findings stay private: sharing is opt-in, always. `src/lib/sharing/`.
 */
export const campaignSharing = sqliteTable("campaign_sharing", {
  campaignId: text("campaign_id").primaryKey(),
  postMission: integer("post_mission", { mode: "boolean" }).notNull().default(false),
  postResult: integer("post_result", { mode: "boolean" }).notNull().default(false),
  findingsPublic: integer("findings_public", { mode: "boolean" }).notNull().default(false),
  updatedAt: integer("updated_at").notNull(),
});
export type CampaignSharingRow = typeof campaignSharing.$inferSelect;

/**
 * WHAT PEOPLE FOUND (relaunch, 20 Nov 2026). One row per test: the findings grouped from its PAID
 * answers, kept so a reader never waits on a model. `paidAnswers` is how many paid answers the build
 * read, which is what decides a rebuild; `engine` is the model id that grouped them, or `plain` when
 * no model was available and each answer stands as its own finding. `src/lib/report/`.
 */
export const campaignFindings = sqliteTable("campaign_findings", {
  campaignId: text("campaign_id").primaryKey(),
  json: text("json", { mode: "json" }).$type<StoredFindings>().notNull(),
  paidAnswers: integer("paid_answers").notNull(),
  engine: text("engine").notNull(),
  builtAt: integer("built_at").notNull(),
});
export type CampaignFindingsRow = typeof campaignFindings.$inferSelect;

/** One stored finding. A count is never stored: it is the number of distinct ids, every time. */
export interface StoredFinding {
  title: string;
  kind: "stuck" | "bug" | "liked" | "idea" | "other";
  submissionIds: string[];
  /** each `text` is an exact substring of that submission's own answer, checked in code. */
  quotes: { submissionId: string; text: string }[];
  /** one suggested fix, a model's sentence that survived the checks (no link, no instruction, no invented number). */
  fix?: string;
  /** the id of the problem in Sage's own first look that this finding matches ("P2"); set only when code confirms shared words. */
  sageSaw?: string;
  /**
   * Set by the plain report only: this finding IS the people who tapped that they stopped on this rung and
   * wrote no problem of their own. Its title is the rung's name, so it is never offered as a thing to fix
   * beside the main action's own count.
   */
  rung?: "first-screen" | "found-start" | "started";
}
export interface StoredFindings {
  findings: StoredFinding[];
  /**
   * For answers to the core mission: whether the person's first impression matches what the product
   * says it is. A model's label per answer, checked in code (a real answer id, one of three values);
   * "X of N understood it" is counted from these on every read and never stored as a number.
   */
  understood?: { submissionId: string; read: "yes" | "partly" | "no" }[];
}

/**
 * KEEP ME POSTED. A tester's consent to hear from the builder whose product they tried, with the one
 * contact they chose to share. Deleting the row withdraws it. `contact` is read by the test's owner
 * and nobody else.
 */
export const keepPosted = sqliteTable(
  "keep_posted",
  {
    submissionId: text("submission_id").primaryKey(),
    campaignId: text("campaign_id").notNull(),
    /** 'x' | 'email' | 'wallet'. */
    contactKind: text("contact_kind").$type<"x" | "email" | "wallet">().notNull(),
    contact: text("contact").notNull(),
    createdAt: integer("created_at").notNull(),
  },
  (t) => [index("keep_posted_campaign_idx").on(t.campaignId)],
);
export type KeepPostedRow = typeof keepPosted.$inferSelect;

/**
 * SAGE ON X (relaunch, 20 Nov 2026). Sage's own X account is the agent's public hands: it posts a
 * test's mission and its result when the builder said yes, and replies when someone tags it with a
 * product link. `src/lib/x/`.
 *
 * `x_posts` is written BEFORE anything is sent (`drafted`), so a post is on the record whether X took
 * it or not, and the unique `subject_key` (`mission:<campaignId>`, `result:<campaignId>`,
 * `reply:<tweetId>`) is what makes it one post per subject, ever.
 */
export type XPostKind = "mission" | "result" | "reply";
export type XPostStatus = "drafted" | "posted" | "skipped" | "failed";
export const xPosts = sqliteTable(
  "x_posts",
  {
    id: integer("id").primaryKey({ autoIncrement: true }),
    kind: text("kind").$type<XPostKind>().notNull(),
    subjectKey: text("subject_key").notNull(),
    text: text("text").notNull(),
    /** a post that carries a link is priced differently by X */
    hasUrl: integer("has_url", { mode: "boolean" }).notNull().default(false),
    /** the post this one answers (replies only): always a post that tagged Sage */
    inReplyTo: text("in_reply_to"),
    status: text("status").$type<XPostStatus>().notNull().default("drafted"),
    reason: text("reason"),
    tweetId: text("tweet_id"),
    /** what X charged for it, in millionths of a dollar */
    costMicros: integer("cost_micros").notNull().default(0),
    createdAt: integer("created_at").notNull(),
    postedAt: integer("posted_at"),
  },
  (t) => [uniqueIndex("x_posts_subject_unq").on(t.subjectKey), index("x_posts_created_idx").on(t.createdAt)],
);
export type XPost = typeof xPosts.$inferSelect;

/** A post that tagged Sage. `started_id` is the inspection it started, when it started one. */
export type XMentionState = "new" | "trying" | "replied" | "ignored";
export const xMentions = sqliteTable(
  "x_mentions",
  {
    tweetId: text("tweet_id").primaryKey(),
    authorId: text("author_id").notNull(),
    authorUsername: text("author_username"),
    /** when the author's X account was made (epoch seconds); a young account is not answered */
    authorCreatedAt: integer("author_created_at"),
    text: text("text").notNull(),
    /** the product link the post carried */
    url: text("url"),
    state: text("state").$type<XMentionState>().notNull().default("new"),
    reason: text("reason"),
    /** the inspection job this mention started */
    startedId: text("started_id"),
    createdAt: integer("created_at").notNull(),
    handledAt: integer("handled_at"),
  },
  (t) => [
    index("x_mentions_state_idx").on(t.state),
    index("x_mentions_author_idx").on(t.authorId, t.createdAt),
    index("x_mentions_started_idx").on(t.startedId),
  ],
);
export type XMention = typeof xMentions.$inferSelect;

/** Small facts the X agent keeps between ticks: the mentions `since_id`, its own user id, a rate-limit reset. */
export const xCursor = sqliteTable("x_cursor", {
  key: text("key").primaryKey(),
  value: text("value").notNull(),
  updatedAt: integer("updated_at").notNull(),
});

/** What X was paid, per UTC day (`YYYY-MM-DD`), reads included. The daily ceiling reads this. */
export const xSpend = sqliteTable("x_spend", {
  day: text("day").primaryKey(),
  costMicros: integer("cost_micros").notNull().default(0),
  calls: integer("calls").notNull().default(0),
  updatedAt: integer("updated_at").notNull(),
});

/**
 * SAGE'S TELEGRAM CHANNEL OF OPEN TESTS (relaunch, 20 Nov 2026). Each test the builder agreed to share
 * (`campaign_sharing.post_mission`) is posted once to the public channel testers follow. Written before
 * it is sent, one row per test ever. `src/lib/telegram/missions-channel.ts`.
 */
export const channelPosts = sqliteTable("channel_posts", {
  /** `mission:<campaignId>` */
  subjectKey: text("subject_key").primaryKey(),
  chatId: text("chat_id").notNull(),
  status: text("status").$type<"drafted" | "posted" | "failed">().notNull(),
  messageId: integer("message_id"),
  reason: text("reason"),
  createdAt: integer("created_at").notNull(),
  postedAt: integer("posted_at"),
});
export type ChannelPostRow = typeof channelPosts.$inferSelect;

/**
 * PERSON IDENTITIES (20 Nov 2026, the tester door). A sign-in account the owner of a wallet proved ON THE
 * SERVER: Google or X read from Privy's verified user record, or the Telegram chat a chat wallet belongs
 * to. Never a value the browser sent. One account is one person: `(provider, subject)` is the primary key,
 * so a subject stays bound to the first wallet that presented it, and a second wallet presenting it is
 * LINKED to the first (`wallet_links`, origin "personhood"), exactly as a repeated World ID nullifier is.
 * `display` (an email or @username) is shown to the owner only, never published.
 */
export type PersonIdentityProvider = "google" | "x" | "telegram";
export const personIdentities = sqliteTable(
  "person_identities",
  {
    provider: text("provider").$type<PersonIdentityProvider>().notNull(),
    subject: text("subject").notNull(),
    /** the wallet in its minimal form, the same key `identity_proofs` and the roster use. */
    walletKey: text("wallet_key").notNull(),
    wallet: text("wallet").notNull(),
    display: text("display"),
    createdAt: integer("created_at").notNull(),
  },
  (t) => [primaryKey({ columns: [t.provider, t.subject] }), index("person_identities_wallet_idx").on(t.walletKey)],
);
export type PersonIdentity = typeof personIdentities.$inferSelect;

/**
 * SAGE'S FIRST LOOK (the core, 21 Nov 2026). One row per inspection: what Sage itself noticed while it
 * tried the product (the trail, the evidence ledger, each problem with its fix, the comprehension
 * read). Written the moment the product map exists, so a builder reads it while the missions are still
 * being written, and again if a model worded it. `engine` is that model's id, or `plain`. The JSON is
 * `FirstLook` (`src/lib/first-look/core.ts`).
 */
export const firstLooks = sqliteTable("first_looks", {
  inspectionId: text("inspection_id").primaryKey(),
  json: text("json", { mode: "json" }).$type<unknown>().notNull(),
  engine: text("engine").notNull(),
  builtAt: integer("built_at").notNull(),
});
export type FirstLookRow = typeof firstLooks.$inferSelect;

/**
 * GET YOUR FIRST USERS (21 Nov 2026). The posts a model worded for a builder, kept so the wording is
 * paid for once per version of the facts (`version` is a hash of them: the counts, the quotes, the
 * product). Written only when the owner asks; a failed wording is kept as `plain` so it is not asked
 * again at once. The JSON is `Drafts` (`src/lib/users/core.ts`).
 */
export const userDrafts = sqliteTable("user_drafts", {
  campaignId: text("campaign_id").primaryKey(),
  version: text("version").notNull(),
  json: text("json", { mode: "json" }).$type<unknown>().notNull(),
  engine: text("engine").notNull(),
  builtAt: integer("built_at").notNull(),
});
export type UserDraftsRow = typeof userDrafts.$inferSelect;

/**
 * WHAT A TESTER TAPPED on a test's core mission: how far they got with the product's main action, and
 * whether they would use it again. Their own taps, one row per answer, kept apart from the written
 * answer so the words Sage judges are only ever the tester's own. The report counts these rows; no
 * model reads or writes them. `src/lib/core-test/`.
 */
export const coreAnswers = sqliteTable(
  "core_answers",
  {
    submissionId: text("submission_id").primaryKey(),
    campaignId: text("campaign_id").notNull(),
    /** 'first-screen' | 'found-start' | 'started' | 'finished'. */
    reached: text("reached").$type<"first-screen" | "found-start" | "started" | "finished">().notNull(),
    /** 'yes' | 'maybe' | 'no'. */
    again: text("again").$type<"yes" | "maybe" | "no">().notNull(),
    createdAt: integer("created_at").notNull(),
  },
  (t) => [index("core_answers_campaign_idx").on(t.campaignId)],
);
export type CoreAnswerRow = typeof coreAnswers.$inferSelect;

/**
 * THE PRODUCT SAFETY SCREEN'S RECORD, one row per product (22 Nov 2026, `src/lib/safety/`). What the screen
 * last found there, whether the operator has been told (once per product and outcome), and a person's decision
 * when one was made: `cleared` overrides a hold or a refusal for that product from then on, `refused` closes
 * it. The signals are `SafetySignal[]` (`product-screen.ts`).
 */
export const productScreens = sqliteTable("product_screens", {
  subject: text("subject").primaryKey(),
  productUrl: text("product_url").notNull(),
  /** the latest inspection that screened this host */
  jobId: text("job_id"),
  outcome: text("outcome").$type<"clear" | "hold" | "refused">().notNull(),
  signals: text("signals", { mode: "json" }).$type<unknown>().notNull(),
  firstSeenAt: integer("first_seen_at").notNull(),
  lastSeenAt: integer("last_seen_at").notNull(),
  /** the outcome the operator was last told about, so one product is one message */
  alertedOutcome: text("alerted_outcome"),
  alertedAt: integer("alerted_at"),
  decision: text("decision").$type<"cleared" | "refused">(),
  decidedAt: integer("decided_at"),
  decisionNote: text("decision_note"),
});
export type ProductScreenRow = typeof productScreens.$inferSelect;

/**
 * WHO CAME TO A TEST (27 Nov 2026, "see everything"). One row per test and visitor: where they first came
 * from, and the first time they signed in and opened the product from the test's page. `visitor` is the
 * first 32 hex characters of the sha256 of a random first-party cookie; no IP address and no user agent is
 * ever stored. `source` is the FIRST touch and is never overwritten. `wallet` is `founderStorageKey` form,
 * set once the visitor is signed in. Read by the test's owner only. `src/lib/db/test-visits.ts`.
 */
export const testVisits = sqliteTable(
  "test_visits",
  {
    campaignId: text("campaign_id").notNull(),
    visitor: text("visitor").notNull(),
    source: text("source").notNull(),
    wallet: text("wallet"),
    firstAt: integer("first_at").notNull(),
    lastAt: integer("last_at").notNull(),
    views: integer("views").notNull().default(1),
    signedInAt: integer("signed_in_at"),
    openedAt: integer("opened_at"),
  },
  (t) => [primaryKey({ columns: [t.campaignId, t.visitor] }), index("test_visits_campaign_idx").on(t.campaignId)],
);
export type TestVisitRow = typeof testVisits.$inferSelect;

/**
 * WHERE A BUILDER HEARS ABOUT THEIR TESTS. One row per builder (`founderStorageKey`): the Telegram chat
 * they bound by opening a single-use link. Muting keeps the row. `src/lib/builder-updates/`.
 */
export const builderChannels = sqliteTable("builder_channels", {
  founderKey: text("founder_key").primaryKey(),
  channel: text("channel").$type<"telegram">().notNull(),
  target: text("target").notNull(),
  mutedAt: integer("muted_at"),
  createdAt: integer("created_at").notNull(),
  updatedAt: integer("updated_at").notNull(),
});
export type BuilderChannelRow = typeof builderChannels.$inferSelect;

/** Every message a builder was sent about a test, once: `(campaign, kind)` is the whole dedupe. */
export const builderNotices = sqliteTable(
  "builder_notices",
  {
    campaignId: text("campaign_id").notNull(),
    kind: text("kind").notNull(),
    sentAt: integer("sent_at").notNull(),
  },
  (t) => [primaryKey({ columns: [t.campaignId, t.kind] })],
);

/**
 * Every message a tester was sent about their OWN answer, once: paid, not paid, held for the builder, or
 * asked for more. Only testers on the alerts roster are ever messaged. `src/lib/tester-updates/`.
 */
export const testerNotices = sqliteTable(
  "tester_notices",
  {
    submissionId: text("submission_id").notNull(),
    kind: text("kind").notNull(),
    sentAt: integer("sent_at").notNull(),
  },
  (t) => [primaryKey({ columns: [t.submissionId, t.kind] })],
);

/**
 * WHERE A BUILDER HEARS BY EMAIL (28 Nov 2026). One row per builder who turned email updates on: the address
 * their own sign-in carries, read from Privy on the server. Shown on a page only masked, never logged, and
 * never a tester's. `src/lib/builder-updates/email.ts`.
 */
export const builderEmails = sqliteTable("builder_emails", {
  founderKey: text("founder_key").primaryKey(),
  email: text("email").notNull(),
  mutedAt: integer("muted_at"),
  createdAt: integer("created_at").notNull(),
  updatedAt: integer("updated_at").notNull(),
});
export type BuilderEmailRow = typeof builderEmails.$inferSelect;

/**
 * VISITS TO SAGE'S OWN PAGES (29 Nov 2026). A daily rollup of distinct visitors: one row per UTC day, kind of
 * page and visitor. `page` is a kind, never a path or an id; `via` is one word (a first-touch tag, or the
 * referrer's class); `visitor` is the hash of the random `sg_v` cookie. No IP address, no user agent.
 * `src/lib/db/site-visits.ts`.
 */
export const siteVisits = sqliteTable(
  "site_visits",
  {
    day: text("day").notNull(),
    page: text("page").notNull(),
    via: text("via").notNull(),
    visitor: text("visitor").notNull(),
    firstAt: integer("first_at").notNull(),
  },
  (t) => [primaryKey({ columns: [t.day, t.page, t.visitor] })],
);

/**
 * A SOLANA LAUNCH COUNTS ONCE PER JOB (migration 0082, 2 Dec 2026): a pool, and the wallet that created it, are
 * claimed by the first person whose answer passes the `solana_launch` check (`db/solana-launch-claims.ts`).
 */
export const solanaLaunchClaims = sqliteTable(
  "solana_launch_claims",
  {
    campaignId: text("campaign_id").notNull(),
    pool: text("pool").notNull(),
    creator: text("creator").notNull(),
    /** the payout wallet of the person whose answer claimed it */
    wallet: text("wallet").notNull(),
    submissionId: text("submission_id").notNull(),
    createdAt: integer("created_at").notNull(),
  },
  (t) => [primaryKey({ columns: [t.campaignId, t.pool] }), uniqueIndex("solana_launch_claims_creator").on(t.campaignId, t.creator)],
);

/**
 * ONE PLACE PER PERSON, BY BROWSER (migration 0084, 3 Dec 2026): the browser each answer was sent from, as the hash of
 * Sage's own visit cookie (`sg_v`, `visitorId`), never an IP address or a user agent. A revised answer may add a
 * second row. Two answers on one job from one browser with different wallets wait for the builder (same-browser.ts).
 */
export const submissionBrowsers = sqliteTable(
  "submission_browsers",
  {
    submissionId: text("submission_id").notNull(),
    campaignId: text("campaign_id").notNull(),
    visitor: text("visitor").notNull(),
    at: integer("at").notNull(),
  },
  (t) => [primaryKey({ columns: [t.submissionId, t.visitor] }), index("submission_browsers_campaign_visitor").on(t.campaignId, t.visitor)],
);

/**
 * A LAUNCH SIGNED IN THE WALLET'S OWN APP (migration 0083, 3 Dec 2026): the short-lived link a phone needs because
 * Google signs a person in only in their normal browser and a Solana wallet signs only in its own app
 * (`db/solana-sign-handoffs.ts`). `key` is the sha256 of the link's token, never the token.
 */
export const solanaSignHandoffs = sqliteTable(
  "solana_sign_handoffs",
  {
    key: text("key").primaryKey(),
    campaignId: text("campaign_id").notNull(),
    missionIdHash: text("mission_id_hash").notNull(),
    /** the wallet Sage pays (the session that made the link), lowercase as the message writes it */
    payee: text("payee").notNull(),
    pool: text("pool").notNull(),
    /** the Solana wallet that signed, once one has */
    wallet: text("wallet"),
    signature: text("signature"),
    /** signatures sent to this link, good or bad: a link takes only so many */
    attempts: integer("attempts").notNull().default(0),
    createdAt: integer("created_at").notNull(),
    expiresAt: integer("expires_at").notNull(),
    signedAt: integer("signed_at"),
  },
  (t) => [index("solana_sign_handoffs_payee").on(t.campaignId, t.payee)],
);
