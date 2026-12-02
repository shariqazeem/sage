#!/usr/bin/env node
/**
 * THE FIRST REAL-MONEY RUN (2 Dec 2026): Sage pays people to launch a real token on Scrip Curve, the founder's
 * own Solana launchpad. Writes the job for the founder's wallet through the secret-gated /api/admin/direct
 * door; nothing is funded and nothing moves. The founder then opens the printed plan, signed in as that wallet,
 * and funds it from their own wallet on Metis.
 *
 * Every launch is checked on Solana before it is paid (src/lib/verify/solana.ts): a Meteora Dynamic Bonding
 * Curve pool on one of Scrip's four public configs (never the demonstration one), gone live after the job did,
 * created by the Solana wallet that signs Sage's claim message. One pool, and one creator wallet, count once.
 *
 * USAGE (on the VM, from the app's folder)
 *   SAGE_ADMIN_SECRET=… node scripts/scrip-launch-job.mjs <founderWallet> [places] [usdPerLaunch]
 *   defaults: 8 places, $20 a launch
 *   --dry   print the spec and send nothing
 *
 * ENV
 *   SAGE_ADMIN_SECRET   required: must match the server's.
 *   SAGE_ADMIN_URL      optional: default http://localhost:3000.
 */
import { scripLaunchSpec } from "./scrip-launch-spec.mjs";

const args = process.argv.slice(2).filter((a) => a !== "--dry");
const dry = process.argv.includes("--dry");
const [founder, placesArg, usdArg] = args;
const places = Number(placesArg ?? 8);
const usd = Number(usdArg ?? 20);
if (!/^0x[0-9a-fA-F]{40}$/.test(founder ?? "") || !Number.isInteger(places) || places < 1 || places > 50 || !(usd >= 0.5)) {
  console.error("Usage: node scripts/scrip-launch-job.mjs <founderWallet 0x…> [places 1-50] [usdPerLaunch] [--dry]");
  process.exit(1);
}

const spec = scripLaunchSpec(places, usd);

if (dry) {
  console.log(JSON.stringify({ founder, spec }, null, 2));
  console.log(`\n${places} places x $${usd.toFixed(2)} = $${(places * usd).toFixed(2)} (nothing sent: --dry)`);
  process.exit(0);
}

const secret = process.env.SAGE_ADMIN_SECRET;
if (!secret) {
  console.error("Set SAGE_ADMIN_SECRET (must match the server's value).");
  process.exit(1);
}
const base = (process.env.SAGE_ADMIN_URL || "http://localhost:3000").replace(/\/$/, "");
const res = await fetch(`${base}/api/admin/direct`, {
  method: "POST",
  headers: { "content-type": "application/json", "x-sage-admin-secret": secret },
  body: JSON.stringify({ founder, spec }),
});
const out = await res.json().catch(() => ({}));
if (!res.ok || !out.ok) {
  console.error(`refused (${res.status}): ${out.error ?? "unknown"}`);
  process.exit(1);
}
console.log(`Job written for ${founder}: ${places} places x $${usd.toFixed(2)}.`);
const site = (process.env.SAGE_SITE_URL || "https://sagepays.xyz").replace(/\/$/, "");
console.log(`Plan: ${String(out.planUrl).startsWith("http") ? out.planUrl : `${site}${out.planUrl}`}`);
console.log("Open it signed in as that wallet, then fund it from your own wallet on Metis.");
