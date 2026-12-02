import { denominated } from "@/lib/money/currency";
import "server-only";

/**
 * Canonical V2 campaign economics for public display. A campaign_v2 campaign's money truth
 * is the SUM of its locked missions (reward × cap) — funded, paid, and remaining — never
 * the single V1 `rewardAmount`/`maxRecipients` fields (which are meaningless for a
 * multi-mission plan and produce the "$0 of $0" bug). Paid counts come from the real
 * settled submissions per mission. Pure DB read; the vault balance is a best-effort add.
 */

import { listMissions, countPaidForMission } from "@/lib/db/campaigns";
import { isTestnetChain, tokenSymbol as tokenSym } from "@/lib/format";
import type { Campaign } from "@/lib/db/schema";
import { hasMissionPlan } from "./vault-kind";

export interface V2MissionView {
  missionKey: string;
  missionIdHash: string;
  specDigest: string | null;
  title: string;
  objective: string;
  instructions: string;
  targetSurface: string;
  criteria: string[];
  evidenceList: string[];
  rewardBase: number;
  maxCompletions: number;
  paid: number;
  remainingSlots: number;
  status: string;
  /** P16 money gate — "observation-based" missions are founder-approved (never auto-paid). */
  verifiabilityClass: "url-verifiable" | "observation-based";
  /** the operator's explicit verification contract kind, when the mission carries one — what the board's
   *  evidence coaching is keyed by (an artifact gig asks for the page YOU created, not "text you saw"). */
  verificationKind?: VerificationKindView;
  /** true once every completion slot is paid (the mission is full). */
  full: boolean;
  /** "J$5,000 → $31.57 @ 158.37" when the founder priced in their currency; absent = USD. */
  denominated?: string | null;
}

export type VerificationKindView = "artifact_url" | "public_url" | "onchain_tx" | "onchain_state" | "sage_record" | "solana_launch" | "observation";
const KINDS: readonly VerificationKindView[] = ["artifact_url", "public_url", "onchain_tx", "onchain_state", "sage_record", "solana_launch", "observation"];
export function verificationKindOf(contract: unknown): VerificationKindView | undefined {
  const k = (contract as { kind?: unknown } | null)?.kind;
  return typeof k === "string" && (KINDS as readonly string[]).includes(k) ? (k as VerificationKindView) : undefined;
}

export interface V2Economics {
  isV2: boolean;
  chainId: number;
  tokenSymbol: string;
  isTestnet: boolean;
  vaultAddress: string;
  status: string;
  totalFundedBase: number;
  paidBase: number;
  remainingBase: number;
  missionCount: number;
  totalCompletions: number;
  paidCompletions: number;
  missions: V2MissionView[];
}

/** Compute the real V2 economics for a campaign_v2 campaign from its locked missions. */
export function v2Economics(campaign: Campaign): V2Economics {
  const chainId = campaign.chainId ?? 59902;
  const rows = listMissions(campaign.id).filter((m) => m.status !== "closed");
  const missions: V2MissionView[] = rows.map((m) => {
    const paid = countPaidForMission(m.missionIdHash);
    const remainingSlots = Math.max(0, m.maxCompletions - paid);
    return {
      missionKey: m.missionKey,
      missionIdHash: m.missionIdHash,
      specDigest: m.specDigest ?? null,
      title: m.title,
      objective: m.objective,
      instructions: m.instructions,
      targetSurface: m.targetSurface,
      criteria: m.criteria,
      evidenceList: m.evidenceList,
      rewardBase: m.rewardAmount,
      maxCompletions: m.maxCompletions,
      paid,
      remainingSlots,
      status: m.status,
      verifiabilityClass: m.verifiabilityClass,
      ...(verificationKindOf(m.verificationContract) ? { verificationKind: verificationKindOf(m.verificationContract) } : {}),
      full: remainingSlots === 0,
      denominated: denominated(campaign, m.rewardLocal ?? null, m.rewardAmount / 1_000_000),
    };
  });

  const totalFundedBase = missions.reduce((s, m) => s + m.rewardBase * m.maxCompletions, 0);
  const paidBase = missions.reduce((s, m) => s + m.rewardBase * m.paid, 0);
  return {
    // "is this a mission-plan campaign", not "is this EVM" — a Starknet vault carries exactly
    // the same per-mission economics this function computes.
    isV2: hasMissionPlan(campaign.vaultKind),
    chainId,
    tokenSymbol: tokenSym(chainId),
    isTestnet: isTestnetChain(chainId),
    vaultAddress: campaign.vaultAddress,
    status: campaign.status,
    totalFundedBase,
    paidBase,
    remainingBase: Math.max(0, totalFundedBase - paidBase),
    missionCount: missions.length,
    totalCompletions: missions.reduce((s, m) => s + m.maxCompletions, 0),
    paidCompletions: missions.reduce((s, m) => s + m.paid, 0),
    missions,
  };
}
