-- A SOLANA LAUNCH COUNTS ONCE PER JOB (2 Dec 2026). A pool, and the wallet that created it, are claimed by the
-- first person whose answer passes the check; another person naming the same pool or creator is refused.
-- The same person submitting again (the same payout wallet) is not a second claim.
CREATE TABLE IF NOT EXISTS `solana_launch_claims` (
  `campaign_id` text NOT NULL,
  `pool` text NOT NULL,
  `creator` text NOT NULL,
  `wallet` text NOT NULL,
  `submission_id` text NOT NULL,
  `created_at` integer NOT NULL,
  PRIMARY KEY(`campaign_id`, `pool`)
);--> statement-breakpoint
CREATE UNIQUE INDEX IF NOT EXISTS `solana_launch_claims_creator` ON `solana_launch_claims` (`campaign_id`, `creator`);
