import { announceNewWork } from "@/lib/roster/notify";
import { notifyBuilders } from "@/lib/builder-updates/notify";
import { notifyTesters } from "@/lib/tester-updates/notify";
import { reapSiteVisits } from "@/lib/db/site-visits";
import { runOperatorTick } from "@/lib/operator/tick";
import { NextResponse, after, type NextRequest } from "next/server";
import {
  acquireLock,
  casSubmissionStatus,
  countPaidByWalletsInCampaign,
  countPaidForMission,
  getCampaign,
  getDecisionBySubmission,
  getMissionByHash,
  getSubmission,
  hasStaleEvent,
  listApprovedSubmissions,
  listPendingAutopilotSubmissionIds,
  listUnresolvedSubmissionsOlderThan,
  recordEvent,
  recordEventOnce,
  releaseLock,
  resetStaleSettling,
  updateSubmission,
} from "@/lib/db/campaigns";
import type { Campaign, Submission } from "@/lib/db/schema";
import { nowSeconds } from "@/lib/db/keys";
import { journalHeld, resolveApprovedTerminal, runDeputyOnSubmission } from "@/lib/deputy/pipeline";
import { ensureDecision, OBSERVATION_ABSTAIN_MODEL } from "@/lib/deputy/decisions";
import { notifyTelegram } from "@/lib/deputy/notify";
import { hasLlm } from "@/lib/deputy/brain";
import { settleByRail } from "@/lib/campaigns/settle-dispatch";
import { payoutActionReplayMode, runPayoutActionReplay } from "@/lib/deputy/payout-replay";
import { dbReplayJournal } from "@/lib/db/payout-replay-journal";
import { payPendingFees } from "@/lib/x402/fees";
import { runCampaignHealthNudges } from "@/lib/campaigns/health-nudge";
import { watchPayoutConsolidation, watchPayoutConsolidationEvm } from "@/lib/deputy/consolidation";
import { finalizationFor } from "@/lib/deputy/finalization-db";
import { minutesLabel, refusedOnChain, windowSecondsFor } from "@/lib/deputy/finalization";
import { personWallets } from "@/lib/identity/person";
import { notifyRecipientPaid } from "@/lib/telegram/founder-notify";
import { siteUrl } from "@/lib/site";
import type { RailSettleOutcome } from "@/lib/campaigns/settle-dispatch";
import { encodeDetail } from "@/lib/campaigns/journal";
import { short } from "@/lib/format";
import { reapStalledInspections } from "@/lib/launch/job";
import { renewDuePlans } from "@/lib/plans/renewal";
import { openDueRounds } from "@/lib/programmes/rounds";
import { checkMilestones } from "@/lib/numbers/milestones";
import { collectAdvanceRepayments } from "@/lib/advance/collect";
import { armCreditAlerts, creditStatus, judgeOutOfCredit, probeBrokenModels, probeClosedProviders } from "@/lib/llm/credit-alert";
import { lastReopenedAt } from "@/lib/llm/wire";
import { queueDueFindings } from "@/lib/report";
import { runXAgent } from "@/lib/x/agent";
import { postMissionsToChannel } from "@/lib/telegram/missions-channel";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";
export const maxDuration = 60;

const LOCK = "deputy_sweep";
const LOCK_TTL = 55; // < maxDuration and < the 5-minute cron interval
const STALE_SETTLING_SEC = 300; // a 'settling' row older than this crashed
/**
 * How long a heuristic receipt stays eligible for a paid LLM upgrade. A transient provider outage
 * resolves in minutes; anything still failing after two hours is persistent, and retrying it every
 * five minutes forever is how ~$9 of credits burned on 2026-08-18 with nobody using the system.
 */
const LLM_UPGRADE_MAX_AGE_SEC = 2 * 3600;

/**
 * Authorize a sweep. Accepts our own `x-deputy-cron-secret` (the local watcher /
 * manual calls) OR Vercel Cron's `Authorization: Bearer <CRON_SECRET>`. With no
 * secret configured the endpoint is closed (there is no open trigger).
 */
function authorized(req: NextRequest): boolean {
  const ours = process.env.DEPUTY_CRON_SECRET?.trim();
  if (ours && req.headers.get("x-deputy-cron-secret") === ours) return true;
  const vercel = process.env.CRON_SECRET?.trim();
  if (vercel && req.headers.get("authorization") === `Bearer ${vercel}`) return true;
  return false;
}

async function runSweep() {
  const summary = {
    staleReset: 0,
    retried: 0,
    autopilot: { settled: 0, held: 0, skipped: 0 },
    timelock: { settled: 0, other: 0 },
    fees: { settled: 0, pending: 0 },
    /** never-arrives guard: unresolved submissions past the silence bound flagged this tick. */
    stale: 0,
    /** heuristic receipts too old to keep buying an LLM upgrade for — the spend ceiling working. */
    upgradeExpired: 0,
    /** inspection jobs whose runner died, recovered this tick. */
    inspections: { retried: 0, failed: 0 },
    /** one-time quiet-campaign founder nudges sent this tick (48h, zero submissions). */
    nudges: { nudged: 0 },
    consolidation: { scanned: 0, linked: 0 },
    consolidationEvm: { scanned: 0, linked: 0 },
    finalization: { waiting: 0, finalized: 0, revoked: 0, returned: 0, held: 0 },
    /** the standing mandate's own turn: what the agent proposed, committed, launched and reclaimed. */
    operator: { founders: 0, reclaimed: 0, reclaimedBase: 0, launched: 0, committed: 0, proposed: 0, held: [] as string[] },
    /** new work the roster was told about, and how many people were reached. */
    roster: { campaigns: 0, sent: 0 },
    /** builders told about their own tests on Telegram (they asked): tests with news, messages sent. */
    builders: { tests: 0, sent: 0, failed: 0 },
    /** testers on the alerts roster told what happened to their own answer. */
    testers: { sent: 0, failed: 0, baselined: 0 },
    /** plans that renew like a card: reminded, renewed from the Sage balance, failed, recovered. */
    billing: { candidates: 0, reminded: 0, charged: 0, failed: 0, recovered: 0 },
    programmes: { due: 0, opened: 0, waiting: 0, failed: 0, skipped: 0, closed: 0 },
    /** round figures reached this tick (100 payouts by the agent, the first other team), told to the operator once. */
    milestones: { seeded: 0, reached: [] as string[] },
    advances: { advances: 0, collected: 0, collectedBase: 0, missed: 0, paused: null as string | null },
    /** model accounts out of credit (credit-alert.ts): which, asked again this tick, and how many came back. */
    llm: { closed: [] as ReturnType<typeof creditStatus>, probed: 0, reopened: 0 },
    /** heuristic receipts waiting for the judge's account to be topped up (no upgrade bought while it is empty). */
    waitingOnModel: 0,
    /** tests whose paid answers changed, and how many had their findings queued for a rebuild (at most 2). */
    findings: { due: 0, queued: 0 },
    /** Sage on X this tick: what was posted, drafted, skipped, and the day's spend. Null while it could not run. */
    x: null as Awaited<ReturnType<typeof runXAgent>> | null,
    /** Sage's Telegram channel of open tests this tick. Null while it could not run. */
    channel: null as Awaited<ReturnType<typeof postMissionsToChannel>> | null,
  };

  // (00) AN EMPTY MODEL ACCOUNT, ASKED AGAIN. Only while one is known to be empty, so a healthy system makes
  // no call here. A top-up is noticed within a tick, the operator hears it, and the re-judging below opens.
  armCreditAlerts();
  const probe = await probeClosedProviders().catch(() => ({ probed: 0, reopened: 0 }));
  summary.llm = { closed: creditStatus(), ...probe };
  // ...and a model the wire is passing over (5xx to every call) is asked once a tick, so an idle server
  // notices it recover too. No call while nothing is broken.
  await probeBrokenModels().catch(() => undefined);
  const judgeDown = judgeOutOfCredit();
  const reopenedAt = lastReopenedAt();

  // (0) recover crashed 'settling' rows so they can be re-processed.
  summary.staleReset = resetStaleSettling(nowSeconds() - STALE_SETTLING_SEC);

  // (0b) NEVER-ARRIVES GUARD — the standing invariant that no submission sits unresolved past the
  // silence bound, WHATEVER the cause. The processing loop below rightly skips terminal campaigns
  // (their vaults can never settle) — which is exactly how two testers sat "verifying" on the public
  // board for 14–15 days until a human stumbled on them. A wrong answer is survivable; silence is
  // not. This journals + notifies the operator once as each row crosses the bound (the crossing
  // window matches the sweep cadence, so it fires ~once per row, without any new schema).
  {
    const STALE_SUBMISSION_SEC = 24 * 3600; // the silence bound
    const now = nowSeconds();
    for (const s of listUnresolvedSubmissionsOlderThan(now - STALE_SUBMISSION_SEC)) {
      const age = now - s.createdAt;
      summary.stale += 1;
      // Fire once PER ROW, not once per time window. A window only fires for rows that cross the
      // bound while the sweeper happens to be running, so an outage — the case most likely to leave
      // a tester waiting — would produce no alert at all. The journal remembers instead.
      if (!hasStaleEvent(s.id)) {
        recordEvent({
          campaignId: s.campaignId,
          submissionId: s.id,
          kind: "submission_stale",
          // A tester can read this. It says what is true, and that it is our problem, not theirs.
          detail: `Still unresolved after ${Math.round(age / 3600)}h. Flagged for a human to finish it.`,
        });
        void notifyTelegram(
          `⚠️ <b>Stale submission</b>\n${s.id} unresolved for ${Math.round(age / 3600)}h (status ${s.status}, campaign ${s.campaignStatus}). No tester should wait in silence — resolve or refund it.`,
        );
      }
    }
  }

  // (ii)+(iii) run the pipeline over pending autopilot submissions it missed,
  // retrying a transient LLM failure (a heuristic receipt while a key exists).
  for (const id of listPendingAutopilotSubmissionIds()) {
    const dec = getDecisionBySubmission(id);
    /**
     * THE UPGRADE RETRY IS BOUNDED BY AGE — because an unbounded one bills forever.
     *
     * MEASURED 2026-08-18: nine submissions on a dead campaign each carried a heuristic receipt
     * (the brain kept returning output the strict brief parser rejected). This branch forced a
     * fresh LLM decision on all nine every tick; each attempt retried 3× and then through the
     * fallback provider, so ~650 CALLS AN HOUR were billed and discarded — around $9 of credits in
     * a few hours with no user on the system. Nothing recorded it: a failed brain run writes no
     * `decisions` row, so the loop was invisible to every DB-level check and showed up only in the
     * error log.
     *
     * The retry exists for a TRANSIENT outage — the LLM is briefly down, a heuristic receipt gets
     * written, and the upgrade lands minutes later. A failure still unresolved hours later is not
     * transient, it is persistent, and paying to rediscover that on a five-minute cadence is pure
     * waste. Past the bound the heuristic receipt stands (it can never auto-pay) and the
     * never-arrives guard above already escalates the row to a human.
     */
    // An observation-lane ABSTAIN is a correct FINAL receipt, not a degraded one — there is no LLM
    // upgrade to buy. Without this exclusion the sweep would delete + reinsert it every tick.
    const wantsUpgrade =
      !!dec && dec.engine === "heuristic" && dec.model !== OBSERVATION_ABSTAIN_MODEL && hasLlm();
    const createdAt = getSubmission(id)?.createdAt ?? 0;
    /**
     * WORK HELD WHILE THE JUDGE'S ACCOUNT WAS EMPTY IS RE-JUDGED WHEN IT COMES BACK. The two-hour bound is
     * for a heuristic receipt the model keeps failing on. An outage is different: nothing was spent, and the
     * worker did nothing wrong. So a receipt written before the account came back gets its two hours from
     * that moment (5 Nov 2026: CommonStack sat at $0 for hours, longer than the bound).
     */
    const withinBound =
      nowSeconds() - createdAt < LLM_UPGRADE_MAX_AGE_SEC ||
      (reopenedAt !== null && createdAt * 1000 <= reopenedAt && Date.now() - reopenedAt < LLM_UPGRADE_MAX_AGE_SEC * 1000);
    if (wantsUpgrade && judgeDown) {
      // nothing to buy: the account answers nobody. It is asked again next tick (above).
      summary.waitingOnModel += 1;
    } else if (wantsUpgrade && withinBound) {
      await ensureDecision(id, { force: true }).catch(() => null);
      summary.retried += 1;
    } else if (wantsUpgrade) {
      summary.upgradeExpired += 1;
    }
    const r = await runDeputyOnSubmission(id).catch(() => null);
    if (r?.action === "settled") summary.autopilot.settled += 1;
    else if (r?.action === "held") summary.autopilot.held += 1;
    else summary.autopilot.skipped += 1;
  }

  // (i) re-fire settle for approved submissions whose vendor timelock matured. PAYOUT ACTION REPLAY (Phase 4)
  // dominates THIS automated broadcast sink too: for a canary action mission, Sage re-performs the action in a
  // fresh guarded browser (product drift between approval and timelock maturity is exactly this risk) and HOLDS
  // on any non-reproduced result BEFORE settleApprovedSubmission. Subtractive; off by default → no-op.
  for (const sub of listApprovedSubmissions()) {
    const campaign = getCampaign(sub.campaignId);
    if (!campaign) continue;
    // THE FINALIZATION WINDOW. An agent-approved payout on an open campaign settles only after the
    // window, and only if the watch has nothing to say about what arrived in the meantime. A
    // founder's explicit release carries no window. See src/lib/deputy/finalization.ts.
    const fin = finalizationFor(sub, campaign.visibility, nowSeconds());
    if (fin.state === "waiting") { summary.finalization.waiting += 1; continue; }
    if (fin.state === "hold") {
      // tied to another answer on this job: back to the builder, never paid on the agent's approval alone. The
      // pipeline holds it from the next tick (it reads the same link), and the builder pays or declines it.
      if (casSubmissionStatus(sub.id, "approved", "pending")) {
        journalHeld(campaign, sub, fin.reason);
        void notifyTelegram(`✋ <b>Back to you</b>\n${campaign.title}\n${short(sub.wallet)}\n${fin.reason}`);
        summary.finalization.held += 1;
      }
      continue;
    }
    if (fin.state === "revoke") {
      if (casSubmissionStatus(sub.id, "approved", "rejected")) {
        updateSubmission(sub.id, { rejectReason: fin.reason });
        recordEvent({ campaignId: campaign.id, submissionId: sub.id, kind: "submission_rejected", detail: encodeDetail(`${short(sub.wallet)} · ${fin.reason}`) });
        void notifyTelegram(`⏹️ <b>Revoked by Sage</b>\n${campaign.title}\n${short(sub.wallet)}\n${fin.reason}`);
        summary.finalization.revoked += 1;
      }
      continue;
    }
    if (fin.state === "finalize") summary.finalization.finalized += 1;
    // LAST LOOK BEFORE MONEY MOVES. The caps this was approved under may have filled in the half hour
    // since (a payout that raced it, a founder's release): a mission whose every slot is paid, or a
    // wallet already paid its limit on this job. Both are final, so the row is closed with the reason
    // the worker reads, never sent to the vault to be refused for gas. A founder's own release may go
    // past the per-wallet limit (the pipeline holds it for exactly that choice); past a full mission
    // nothing can.
    {
      const mission = sub.missionIdHash ? getMissionByHash(campaign.id, sub.missionIdHash) : null;
      const full = !!mission && countPaidForMission(mission.missionIdHash) >= mission.maxCompletions;
      const capped = fin.state === "finalize" && countPaidByWalletsInCampaign(campaign.id, personWallets(sub.wallet)) >= campaign.perWalletPayoutCap;
      if (full || capped) {
        if (resolveApprovedTerminal(campaign, sub, full ? "missionFull" : "walletCap")) summary.finalization.returned += 1;
        continue;
      }
    }
    if (payoutActionReplayMode() !== "off" && sub.missionIdHash) {
      const mission = getMissionByHash(campaign.id, sub.missionIdHash);
      if (mission) {
        const replay = await runPayoutActionReplay(campaign, mission.missionKey, { journal: dbReplayJournal, submissionId: sub.id }).catch(() => ({ decision: "hold" as const, code: "internal_error" as const }));
        if (replay.decision === "hold") { summary.timelock.other += 1; continue; } // veto → never broadcast
      }
    }
    try {
      /**
       * THE MANUALLY-APPROVED PATH HAS TO ROUTE BY RAIL TOO.
       *
       * This called the EVM settle flow for every approved submission, whatever chain its campaign
       * settles on — and that flow's first act is `getAddress(campaign.vaultAddress)`, which throws
       * on a felt. So a founder who reviewed a held Starknet submission and approved it got nothing:
       * the sweep counted it as "other" and tried again on every tick, forever.
       *
       * It is the likeliest path of all right now. Autopay holds anything below the bar, and a held
       * submission is exactly what a founder approves by hand.
       */
      const { outcome } = await settleByRail(campaign, sub);
      if (outcome.settled) {
        summary.timelock.settled += 1;
        if (fin.state === "finalize") recordFinalizedAutopay(campaign, sub, outcome);
      } else {
        summary.timelock.other += 1;
        // A VAULT'S REFUSAL IS AN ANSWER, NOT A WAIT. A refused intent is final (settlement-attempts),
        // so leaving the row approved re-tried it on every tick forever and re-posted the refusal each
        // time. It goes back to the pipeline, which answers it: a full mission or a spent limit in
        // words the worker reads, anything else held for the founder. ONLY a refusal the chain
        // recorded (a transaction): a V1 vault's "approval still inside its timelock" carries a check
        // index and no transaction, and that row must stay approved until the timelock matures.
        if (refusedOnChain(outcome) && casSubmissionStatus(sub.id, "approved", "pending")) {
          updateSubmission(sub.id, { decidedAt: null });
          journalHeld(campaign, sub, `the vault refused this payout (${outcome.reason ?? "a policy check failed"}) \u2014 nothing moved`);
          summary.finalization.returned += 1;
        }
      }
    } catch {
      summary.timelock.other += 1;
    }
  }

  // (ii) INSPECTION JOBS WHOSE RUNNER DIED. Reaping used to happen only when a founder loaded their
  // status page, so a founder who closed the tab left a job saying "Sage is working" forever —
  // measured on prod as five stuck jobs, the oldest idle for over sixty hours. Every deploy restart
  // kills in-flight `after()` work, so this is routine, not exotic. `after()` keeps the retries off
  // the sweep's own response; the batch is small because each retry is a real browser run.
  summary.inspections = reapStalledInspections((fn) => after(fn));

  // RAIL 2 — pay every pending operator fee over the real x402 rail (live only).
  summary.fees = await payPendingFees();

  // LIFECYCLE SENSE (FC Phase 3) — one-time quiet-campaign nudges. Best-effort, never blocks.
  summary.nudges = await runCampaignHealthNudges().catch(() => ({ nudged: 0 }));

  // Where the paid money went: forwards between submitters link their wallets for every future judgment.
  summary.consolidation = await watchPayoutConsolidation().catch(() => ({ scanned: 0, linked: 0 }));
  // the same watch on Metis and every EVM rail: the farm signal must not depend on which network paid
  summary.consolidationEvm = await watchPayoutConsolidationEvm().catch(() => ({ scanned: 0, linked: 0 }));

  // SUPPLY. Tell the people who asked that new work exists — once per campaign, ever, and never more
  // than one message per person per cooldown. Without it the agent launches into an empty room: a
  // campaign nobody sees goes quiet and is reclaimed, which spends attention to prove nothing.
  summary.roster = await announceNewWork().catch((e) => {
    console.error("[sweep] roster announce failed:", e instanceof Error ? e.message : e);
    return { campaigns: 0, sent: 0 };
  });

  // THE BUILDER HEARS TOO (27 Nov 2026). A builder who asked for updates on Telegram is told about a first
  // answer, an answer waiting for them, the findings and the end: once each (src/lib/builder-updates/).
  summary.builders = await notifyBuilders(nowSeconds()).catch((e) => {
    console.error("[sweep] builder updates failed:", e instanceof Error ? e.message : e);
    return { tests: 0, sent: 0, failed: 0 };
  });

  // Site visits are kept 90 days (src/lib/db/site-visits.ts); older days are removed here.
  try {
    reapSiteVisits(nowSeconds());
  } catch (e) {
    console.error("[sweep] site visits reap failed:", e instanceof Error ? e.message : e);
  }

  // AND THE TESTER (28 Nov 2026). A tester who asked Sage to message them hears what happened to their own
  // answer: paid, not paid, passed to the builder, or needs more. Once each (src/lib/tester-updates/).
  summary.testers = await notifyTesters(nowSeconds()).catch((e) => {
    console.error("[sweep] tester updates failed:", e instanceof Error ? e.message : e);
    return { sent: 0, failed: 0, baselined: 0 };
  });

  // PROGRAMMES (6 Nov 2026): each season's next round, from the founder's account, with the same approved
  // job, amounts and people. After every payout path on purpose: a round closes only once nothing in it is
  // moving, and a launch failure is recorded on its round row and can never cost a settlement.
  summary.programmes = await openDueRounds(nowSeconds()).catch((e) => {
    console.error("[sweep] programme rounds failed:", e instanceof Error ? e.message : e);
    return { due: 0, opened: 0, waiting: 0, failed: 0, skipped: 0, closed: 0 };
  });

  // THE STANDING MANDATE. Founders who armed one get the agent's own turn here: reclaim dead boards,
  // deploy what it committed to, commit what has matured past its veto window, propose the next
  // move. Last on purpose — the payout paths above must never wait on a launch decision, and a
  // thrown tick must never cost a settlement.
  summary.operator = await runOperatorTick(nowSeconds(), (fn) => after(fn)).catch((e) => {
    console.error("[sweep] operator tick failed:", e instanceof Error ? e.message : e);
    return { founders: 0, reclaimed: 0, reclaimedBase: 0, launched: 0, committed: 0, proposed: 0, held: [] };
  });

  // THE WATERFALL ON METIS (26 Oct 2026): the pot collects its share of each verified payout a borrower
  // received since their advance, under the approval they gave. After every payout path on purpose: a
  // collection reads payouts that have already settled, and a failure here can never cost one.
  summary.advances = await collectAdvanceRepayments().catch((e) => {
    console.error("[sweep] advance collection failed:", e instanceof Error ? e.message : e);
    return { advances: 0, collected: 0, collectedBase: 0, missed: 0, paused: "error" };
  });

  // PLANS THAT RENEW LIKE A CARD (21 Oct 2026): a reminder three days ahead, the renewal from the
  // owner's Sage balance in the plan's last day. After every payout path on purpose, and guarded: a
  // billing failure is recorded on its renewal row and can never cost a settlement.
  summary.billing = await renewDuePlans(nowSeconds()).catch((e) => {
    console.error("[sweep] plan renewals failed:", e instanceof Error ? e.message : e);
    return { candidates: 0, reminded: 0, charged: 0, failed: 0, recovered: 0 };
  });

  // WHAT PEOPLE FOUND (20 Nov 2026): a test whose paid answers changed gets its findings rebuilt, at most
  // two tests a tick and each at most once in ten minutes. The builds run after the sweep answers, on
  // the background lane, so a slow or empty model can never hold the lock or cost a payout.
  try {
    summary.findings = queueDueFindings(nowSeconds(), (fn) => after(fn));
  } catch (e) {
    console.error("[sweep] findings failed:", e instanceof Error ? e.message : e);
  }

  // MILESTONES (7 Nov 2026): the moment a number first reaches a round figure, read from the same ledger
  // every public page reads, the operator is told once with a post drafted from the real numbers. Last:
  // it only reads what the steps above already settled.
  try {
    const m = checkMilestones(nowSeconds());
    summary.milestones = { seeded: m.seeded, reached: m.reached.map((r) => `${r.series}:${r.threshold}`) };
  } catch (e) {
    console.error("[sweep] milestones failed:", e instanceof Error ? e.message : e);
  }

  // SAGE ON X (relaunch, 20 Nov 2026): a test's mission and its result when the builder said yes, and a
  // reply to a post that tagged Sage. Off unless X_AGENT says otherwise; at most three posts a tick,
  // inside a daily ceiling, each written down before it is sent. Last, and guarded: it only reads what
  // the steps above settled, and X being slow or down can never cost a payout.
  summary.x = await runXAgent(nowSeconds(), { schedule: (fn) => after(fn) }).catch((e) => {
    console.error("[sweep] X agent failed:", e instanceof Error ? e.message : e);
    return null;
  });

  // THE CHANNEL OF OPEN TESTS (relaunch, 20 Nov 2026): the same yes, posted once to Sage's public Telegram
  // channel testers follow. Off until TELEGRAM_MISSIONS_CHAT_ID is set; guarded like the X step.
  summary.channel = await postMissionsToChannel(nowSeconds()).catch((e) => {
    console.error("[sweep] channel failed:", e instanceof Error ? e.message : e);
    return null;
  });

  return summary;
}

async function handle(req: NextRequest) {
  if (!authorized(req)) {
    return NextResponse.json({ error: "unauthorized" }, { status: 401 });
  }
  // Singleton: an overlapping tick (or cron + dev watcher) finds the lock held
  // and exits. Idempotent — the CAS + intentHash make re-runs safe anyway.
  if (!acquireLock(LOCK, LOCK_TTL)) {
    return NextResponse.json({ ok: true, skipped: "another sweep is running" });
  }
  try {
    const summary = await runSweep();
    return NextResponse.json({ ok: true, at: nowSeconds(), ...summary });
  } finally {
    releaseLock(LOCK);
  }
}

export async function POST(req: NextRequest) {
  return handle(req);
}

// Vercel Cron invokes the path with GET — same handler, same auth.
export async function GET(req: NextRequest) {
  return handle(req);
}

/**
 * AN AUTOPAY THAT WAITED OUT ITS WINDOW IS STILL AN AUTOPAY. The pipeline records and announces the
 * payouts it settles at once (members-only work); open work settles here, half an hour later, and
 * got none of it: no `autopay_settled` row (so the hourly pace cap never saw open work), no "Paid by
 * Sage" line, and no message to a person paid into a chat wallet. Idempotent by the payout tx.
 */
function recordFinalizedAutopay(campaign: Campaign, sub: Submission, outcome: RailSettleOutcome): void {
  if (!outcome.txHash) return;
  const recipient = outcome.recipient ?? sub.wallet;
  const amountBase = outcome.amountBase ?? campaign.rewardAmount;
  const window = minutesLabel(windowSecondsFor(campaign.visibility));
  const dec = getDecisionBySubmission(sub.id);
  recordEventOnce({
    campaignId: campaign.id,
    submissionId: sub.id,
    kind: "autopay_settled",
    detail: encodeDetail(`${short(recipient)} \u00b7 paid after the ${window} watch \u00b7 dec ${dec?.id ?? "\u2014"}`),
    txHash: outcome.txHash,
    amount: amountBase,
  });
  void notifyTelegram(`\u2705 <b>Paid by Sage</b>\n${campaign.title}\n$${(amountBase / 1_000_000).toFixed(2)} \u2192 ${short(recipient)} \u00b7 after the ${window} watch\n${siteUrl()}/proof/${outcome.txHash}`);
  void notifyRecipientPaid(campaign, sub, { recipient, amountBase, txHash: outcome.txHash });
}
