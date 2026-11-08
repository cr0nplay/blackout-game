-- Forward-only initial schema. Apply to the existing blackout-leaderboard D1 database.
CREATE TABLE IF NOT EXISTS players (
  id TEXT PRIMARY KEY,
  token_hash TEXT NOT NULL,
  nickname TEXT NOT NULL,
  created_at INTEGER NOT NULL,
  renamed_at INTEGER NOT NULL
);

CREATE TABLE IF NOT EXISTS game_sessions (
  id TEXT PRIMARY KEY,
  player_id TEXT NOT NULL REFERENCES players(id),
  seed INTEGER NOT NULL,
  rules_version TEXT NOT NULL,
  created_at INTEGER NOT NULL,
  expires_at INTEGER NOT NULL,
  used_at INTEGER
);
CREATE INDEX IF NOT EXISTS sessions_player_date ON game_sessions(player_id, created_at DESC);
CREATE INDEX IF NOT EXISTS sessions_expiry ON game_sessions(expires_at);

CREATE TABLE IF NOT EXISTS attempts (
  id TEXT PRIMARY KEY,
  session_id TEXT NOT NULL UNIQUE REFERENCES game_sessions(id),
  player_id TEXT NOT NULL REFERENCES players(id),
  score INTEGER NOT NULL CHECK(score >= 0),
  lines INTEGER NOT NULL CHECK(lines >= 0),
  max_combo INTEGER NOT NULL CHECK(max_combo >= 0),
  duration_ms REAL NOT NULL CHECK(duration_ms >= 0),
  created_at INTEGER NOT NULL,
  rules_version TEXT NOT NULL,
  replay_hash TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS attempts_player_best ON attempts(player_id, score DESC, created_at, id);
CREATE INDEX IF NOT EXISTS attempts_week_best ON attempts(created_at, score DESC, player_id);

CREATE TABLE IF NOT EXISTS rate_limits (
  key TEXT PRIMARY KEY,
  count INTEGER NOT NULL,
  expires_at INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS rate_limits_expiry ON rate_limits(expires_at);
