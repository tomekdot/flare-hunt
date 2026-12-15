-- Adds the display nickname to the per-round score rows.
-- The login stays the identity (unique, used in every URL); the name is only
-- for display and can change between sessions.
-- Run once:
--   wrangler d1 execute flare-hunt-db --remote --file=migration-0002-name.sql -y

ALTER TABLE scores ADD COLUMN name TEXT NOT NULL DEFAULT '';
