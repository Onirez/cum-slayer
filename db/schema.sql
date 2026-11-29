-- Canonical store for cûm slayer. Complementary to the /app/data volume
-- (TTS cache, swap, a9.session). Do not put secrets in this file.
-- Schema version: 1

CREATE TABLE IF NOT EXISTS schema_meta (
  key TEXT PRIMARY KEY,
  value TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS kv (
  key TEXT PRIMARY KEY,
  kind TEXT NOT NULL DEFAULT 'json',
  value_json JSONB,
  value_text TEXT,
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  CHECK (kind IN ('json', 'text')),
  CHECK (
    (kind = 'json' AND value_json IS NOT NULL) OR
    (kind = 'text' AND value_text IS NOT NULL)
  )
);

CREATE TABLE IF NOT EXISTS user_messages (
  user_id TEXT NOT NULL,
  message_id TEXT NOT NULL,
  ts BIGINT NOT NULL,
  channel_id TEXT,
  raw JSONB NOT NULL,
  PRIMARY KEY (user_id, message_id)
);
CREATE INDEX IF NOT EXISTS user_messages_user_ts ON user_messages (user_id, ts);

CREATE TABLE IF NOT EXISTS user_notes_docs (
  user_id TEXT PRIMARY KEY,
  raw JSONB NOT NULL,
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE TABLE IF NOT EXISTS user_memory (
  user_id TEXT PRIMARY KEY,
  raw JSONB NOT NULL,
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE TABLE IF NOT EXISTS migration_runs (
  id SERIAL PRIMARY KEY,
  started_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  finished_at TIMESTAMPTZ,
  source_label TEXT,
  counts JSONB,
  ok BOOLEAN
);

INSERT INTO schema_meta (key, value) VALUES ('version', '1')
  ON CONFLICT (key) DO NOTHING;
