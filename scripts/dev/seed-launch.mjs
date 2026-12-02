#!/usr/bin/env node
/**
 * AN INVENTED LAUNCH TEST FOR THE LOCAL PREVIEW (2 Dec 2026): one live job that pays for a token launched on a
 * Solana launchpad (`solana_launch`), so the test page's signing step (SolanaLaunchClaim) can be seen and clicked.
 * Everything in it is invented; it never touches var/sage.db.
 *
 *   node scripts/dev/seed-cockpit.mjs        (makes var/preview.db, once)
 *   node scripts/dev/seed-launch.mjs
 *   SAGE_DB_PATH=var/preview.db npm run dev
 *   open http://localhost:3000/api/dev/session?address=0x7e57000000000000000000000000000000000001&next=/t/t-launch-preview
 */
import { existsSync } from "node:fs";
import { resolve } from "node:path";
import Database from "better-sqlite3";

if (process.env.NODE_ENV === "production") throw new Error("refusing to run in production");
const DB = resolve("var/preview.db");
if (!existsSync(DB)) throw new Error("run scripts/dev/seed-cockpit.mjs first: it makes var/preview.db");
const sqlite = new Database(DB);

const ID = "t-launch-preview";
const BUILDER = "0xB0B0000000000000000000000000000000000b0b";
const now = Math.floor(Date.now() / 1000);
const hex = (n, len = 64) => `0x${n.toString(16).padStart(len, "0")}`;
const CONTRACT = {
  kind: "solana_launch",
  program: "dbcij3LWUppWqq96dh6gJWwBifmcGfLSB5D4DuSMaqN",
  configs: ["DDKKJ3SsJ8seX1vQxY1csvejYdRESsdz64tnmpaNLJBM", "6k6wqUuaDrWVrFat3bioguVidvkVzgjNZUms3pbM7qEu"],
};

for (const t of ["events", "decisions", "submissions", "missions", "campaign_sharing"]) sqlite.prepare(`delete from ${t} where campaign_id=?`).run(ID);
sqlite.prepare("delete from inspection_jobs where public_campaign_id=?").run(ID);
sqlite.prepare("delete from campaigns where id=?").run(ID);

sqlite
  .prepare(
    `insert into campaigns (id, title, description_md, criteria, condition_type, reward_amount, max_recipients, vault_address, poster_wallet, owner_is_sage, status, created_at, autonomy, autopilot_threshold, chain_id, sandbox, vault_kind, campaign_id_hash, commitment_version, per_wallet_cap, kind, settlement_rail, visibility)
     values (?, ?, ?, '[]', 'approval', 10000000, 5, ?, ?, 0, 'live', ?, 'autopilot', 0.85, 1088, 0, 'campaign_v2', ?, 1, 1, 'gig', 'evm', 'listed')`,
  )
  .run(ID, "Launch your token on an invented launchpad", "An invented launch job for the local preview.", hex(0xfeed, 40), BUILDER, now - 3600, hex(0xabc));

sqlite
  .prepare(
    `insert into missions (id, campaign_id, mission_key, mission_id_hash, title, criteria, reward_amount, max_completions, status, display_order, created_at, updated_at, objective, instructions, verifiability_class, verification_contract, evidence_requirements, evidence_list)
     values (?, ?, 'launch-your-own-token', ?, 'Launch your own token on the launchpad', ?, 10000000, 5, 'active', 0, ?, ?, ?, ?, 'url-verifiable', ?, ?, ?)`,
  )
  .run(
    `m-${ID}`,
    ID,
    hex(0x2),
    JSON.stringify(["The token is launched on the launchpad, on one of its public configs.", "It went live after this job opened, from the Solana wallet that signs the claim."]),
    now - 3600,
    now - 3600,
    "Deliverable: a token launched on the launchpad",
    "1. Open the launchpad with your own Solana wallet.\n2. Pick a stock, a name and a symbol, and approve once.\n3. Come back here, paste your pool's address, and sign the message with the same wallet.",
    JSON.stringify(CONTRACT),
    JSON.stringify(["What is your token for, in a sentence or two?"]),
    JSON.stringify(["What is your token for, in a sentence or two?"]),
  );

console.log(`seeded ${ID} in var/preview.db: open /t/${ID}`);
