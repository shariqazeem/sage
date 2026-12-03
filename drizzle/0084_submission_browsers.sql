-- ONE PLACE PER PERSON, BY BROWSER (3 Dec 2026). On the first Scrip job one person answered from one browser with
-- several Google accounts, each a new wallet. Each answer keeps the browser it was sent from, as the hash of Sage's
-- own visit cookie (`sg_v`, the same hash `test_visits` keeps), never an IP address or a user agent. Two answers on
-- one job from one browser with different wallets wait for the builder (src/lib/deputy/same-browser.ts).
CREATE TABLE IF NOT EXISTS `submission_browsers` (
  `submission_id` text NOT NULL,
  `campaign_id` text NOT NULL,
  `visitor` text NOT NULL,
  `at` integer NOT NULL,
  PRIMARY KEY(`submission_id`, `visitor`)
);--> statement-breakpoint
CREATE INDEX IF NOT EXISTS `submission_browsers_campaign_visitor` ON `submission_browsers` (`campaign_id`, `visitor`);
