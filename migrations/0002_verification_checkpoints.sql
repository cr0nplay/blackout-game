-- Trusted server-side replay progress; clients cannot provide checkpoint state.
ALTER TABLE game_sessions ADD COLUMN verification_state TEXT;
ALTER TABLE game_sessions ADD COLUMN verification_sequence INTEGER NOT NULL DEFAULT 0;
ALTER TABLE game_sessions ADD COLUMN replay_hash TEXT NOT NULL DEFAULT '';
