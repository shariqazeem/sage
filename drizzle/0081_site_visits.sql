-- VISITS TO SAGE'S OWN PAGES, BY SOURCE (29 Nov 2026). A daily rollup of distinct visitors: one row per day,
-- kind of page and visitor. `page` is a kind (home, earn, docs, pricing, test, record, other), never a path
-- or an id; `via` is one word; `visitor` is the hash of a random first-party cookie. No IP, no user agent.
-- Rows older than 90 days are removed by the sweep.
CREATE TABLE IF NOT EXISTS `site_visits` (
  `day` text NOT NULL,
  `page` text NOT NULL,
  `via` text NOT NULL,
  `visitor` text NOT NULL,
  `first_at` integer NOT NULL,
  PRIMARY KEY(`day`, `page`, `visitor`)
);
