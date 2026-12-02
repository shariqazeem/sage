/**
 * The Scrip Curve launch job, as data (2 Dec 2026): what `scrip-launch-job.mjs` sends, and what
 * `src/lib/launch/scrip-launch-spec.test.ts` holds against the direct-campaign schema, so the two never drift.
 */
// Scrip Curve's configs, from webgold's src/lib/curve/deployed.json (public keys only). All five count: scrip.work
// offers both kinds of launch (the public preset, and "every fee to savers" on the demonstration config), and a
// launch from before the job opened never counts, so the founder's own old demonstration pool is never paid.
export const DBC_PROGRAM = "dbcij3LWUppWqq96dh6gJWwBifmcGfLSB5D4DuSMaqN";
export const SCRIP_CONFIGS = [
  "DDKKJ3SsJ8seX1vQxY1csvejYdRESsdz64tnmpaNLJBM", // QQQx, the Nasdaq 100 (public)
  "DpxeQVJF5RhG9N6WDREECJPknCc3r4XFgNaQi6AWD4fZ", // QQQx, the Nasdaq 100 (every fee to savers)
  "6k6wqUuaDrWVrFat3bioguVidvkVzgjNZUms3pbM7qEu", // SPYx, the S&P 500
  "6NUQLujuDwGdeCwzf1EMWjmuCqdn9FGCx2gNAUK6iVQz", // TSLAx, Tesla
  "GNSNuS4boky7XVkWwaXssvRGffWXvnD2VPEksZ2Lkkj1", // NVDAx, Nvidia
];

export function scripLaunchSpec(places = 8, usd = 20) {
  return {
    kind: "gig",
    title: "Launch your token on Scrip Curve",
    productUrl: "https://scrip.work/curve/launch",
    whyItMatters:
      "Scrip Curve is a new Solana launchpad: every token is priced in a stock (the Nasdaq 100, the S&P 500, Tesla or Nvidia), and its trading fees go to people saving in that stock. It needs its first real launches.",
    visibility: "listed",
    milestones: [
      {
        title: "Launch your own token on Scrip Curve",
        instructions: [
          "1. Open scrip.work/curve/launch with your own Solana wallet (Phantom, Solflare or Backpack). About 0.03 SOL covers the new accounts.",
          "2. Pick the stock your token is priced in, give it a name and a symbol, and approve once. Either kind of launch counts, and a first buy is optional.",
          "3. Make it a token for your own project, community or idea. No names of real companies, people or other tokens.",
          "4. Come back here, paste your pool's address, and sign the message with the same Solana wallet. Signing is free and moves nothing.",
          "Sage reads your launch on Solana and pays you once it checks out. You are paid in USDC on Metis, to the wallet you signed in with here; moving it later needs a little METIS.",
        ].join("\n"),
        criteria: [
          "The token is launched on Scrip Curve, on one of its stock configs.",
          "It went live after this job opened, from the Solana wallet that signs the claim.",
          "It is a token for the person's own project, community or idea, not a copy of a real company, person or token.",
        ],
        evidence: { kind: "solana_launch", program: DBC_PROGRAM, configs: SCRIP_CONFIGS },
        rewardUsd: usd,
        slots: places,
        effortMinutes: 10,
      },
    ],
  };
}
