-- One-off migration: from the round-less tables to round-keyed tables.
-- Old rows are kept and tagged with the UTC day of their timestamp.
-- Run once:
--   wrangler d1 execute flare-hunt-db --remote --file=migration-0001-rounds.sql -y

ALTER TABLE claims RENAME TO claims_old;
ALTER TABLE scores RENAME TO scores_old;

CREATE TABLE claims (
  quest      TEXT    NOT NULL,
  round      TEXT    NOT NULL,
  token      INTEGER NOT NULL,
  login      TEXT    NOT NULL,
  created_at INTEGER NOT NULL,
  PRIMARY KEY (quest, round, token, login)
);

CREATE TABLE scores (
  quest        TEXT    NOT NULL,
  round        TEXT    NOT NULL,
  login        TEXT    NOT NULL,
  points       INTEGER NOT NULL DEFAULT 0,
  started_at   INTEGER NOT NULL,
  updated_at   INTEGER NOT NULL,
  completed_at INTEGER NOT NULL DEFAULT 0,
  PRIMARY KEY (quest, round, login)
);

INSERT INTO claims (quest, round, token, login, created_at)
  SELECT quest, strftime('%Y-%m-%d', created_at, 'unixepoch'), token, login, created_at FROM claims_old;

INSERT INTO scores (quest, round, login, points, started_at, updated_at, completed_at)
  SELECT quest, strftime('%Y-%m-%d', updated_at, 'unixepoch'), login, points, updated_at, updated_at, 0 FROM scores_old;

DROP TABLE claims_old;
DROP TABLE scores_old;
