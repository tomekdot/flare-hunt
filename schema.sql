-- Durable store for the flare hunt, keyed by round.
-- A round is one rotation slot (daily by default, see ROUND_HOURS in the
-- worker). Every table carries `round`, so a new round starts from zero for
-- everybody and past rounds stay readable.
CREATE TABLE IF NOT EXISTS claims (
  quest      TEXT    NOT NULL,
  round      TEXT    NOT NULL,
  token      INTEGER NOT NULL,
  login      TEXT    NOT NULL,
  created_at INTEGER NOT NULL,
  PRIMARY KEY (quest, round, token, login)
);

-- Aggregated per player and round. started_at = first /hello or claim,
-- completed_at = the claim that finished the set, so /board can show a time.
CREATE TABLE IF NOT EXISTS scores (
  quest        TEXT    NOT NULL,
  round        TEXT    NOT NULL,
  login        TEXT    NOT NULL,
  name         TEXT    NOT NULL DEFAULT '',
  points       INTEGER NOT NULL DEFAULT 0,
  started_at   INTEGER NOT NULL,
  updated_at   INTEGER NOT NULL,
  completed_at INTEGER NOT NULL DEFAULT 0,
  PRIMARY KEY (quest, round, login)
);

-- How many flares a quest has; written by /next?count=N so /claim can detect
-- a completed set without extra parameters.
CREATE TABLE IF NOT EXISTS quests (
  quest    TEXT    NOT NULL,
  expected INTEGER NOT NULL DEFAULT 0,
  PRIMARY KEY (quest)
);

-- Optional human names for the flares, so the board can say "Tunnel" instead
-- of a bare number. Filled with SQL (wrangler d1 execute), never from the game.
CREATE TABLE IF NOT EXISTS token_labels (
  quest TEXT    NOT NULL,
  token INTEGER NOT NULL,
  label TEXT    NOT NULL,
  PRIMARY KEY (quest, token)
);

-- Owner-scheduled panel announcements. The live panel shows the newest active
-- title in its footer slot; starts/ends are UTC epoch seconds.
CREATE TABLE IF NOT EXISTS events (
  quest      TEXT    NOT NULL,
  id         INTEGER NOT NULL,
  title      TEXT    NOT NULL,
  starts_at  INTEGER NOT NULL,
  ends_at    INTEGER NOT NULL,
  created_at INTEGER NOT NULL,
  PRIMARY KEY (quest, id)
);
