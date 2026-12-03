-- A LAUNCH SIGNED IN THE WALLET'S OWN APP (3 Dec 2026). On a phone, Google signs a person in only in their
-- normal browser, and their Solana wallet signs only in its own app. The test page makes a short-lived link
-- (`key` is the sha256 of its token, never the token); the wallet's app opens it, signs the claim, and the
-- signature waits here for the page that made the link. It proves nothing by being here: the answer is checked
-- exactly as one signed on the page.
CREATE TABLE IF NOT EXISTS `solana_sign_handoffs` (
  `key` text PRIMARY KEY NOT NULL,
  `campaign_id` text NOT NULL,
  `mission_id_hash` text NOT NULL,
  `payee` text NOT NULL,
  `pool` text NOT NULL,
  `wallet` text,
  `signature` text,
  `attempts` integer DEFAULT 0 NOT NULL,
  `created_at` integer NOT NULL,
  `expires_at` integer NOT NULL,
  `signed_at` integer
);--> statement-breakpoint
CREATE INDEX IF NOT EXISTS `solana_sign_handoffs_payee` ON `solana_sign_handoffs` (`campaign_id`, `payee`);
