-- Durable store for the flare hunt.
-- One row per (quest, token, player): a token can be claimed only once per
-- player, so a repeated MediaTracker trigger cannot inflate a score.
CREATE TABLE IF NOT EXISTS claims (
  quest      TEXT    NOT NULL,
  token      INTEGER NOT NULL,
  login      TEXT    NOT NULL,
  created_at INTEGER NOT NULL,
  PRIMARY KEY (quest, token, login)
);

-- Aggregated per player, kept in sync inside the same claim statement.
CREATE TABLE IF NOT EXISTS scores (
  quest      TEXT    NOT NULL,
  login      TEXT    NOT NULL,
  points     INTEGER NOT NULL DEFAULT 0,
  updated_at INTEGER NOT NULL,
  PRIMARY KEY (quest, login)
);

-- Optional human names for the flares, so the board can say "Tunnel" instead
-- of a bare number. Filled with SQL (wrangler d1 execute), never from the game.
CREATE TABLE IF NOT EXISTS token_labels (
  quest TEXT    NOT NULL,
  token INTEGER NOT NULL,
  label TEXT    NOT NULL,
  PRIMARY KEY (quest, token)
);
