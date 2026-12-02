-- PharmaTwin: sessions table - backs app/session_store.py (replaces the old
-- in-memory dict, so sessions survive restarts and work across multiple
-- workers/replicas).
--
-- The app also creates this lazily via session_store._ensure_table(), so
-- running this file is optional; it's the canonical definition and lets the
-- table exist before the first login.
--
-- Expired rows are removed by delete-on-access plus a throttled periodic sweep
-- (session_store.maybe_sweep_expired, driven by the scheduler tick), so the
-- table stays bounded. The expires_at index keeps that sweep an indexed delete.

BEGIN;

CREATE TABLE IF NOT EXISTS sessions (
    session_id text PRIMARY KEY,
    claims     jsonb NOT NULL,
    expires_at timestamptz NOT NULL
);

CREATE INDEX IF NOT EXISTS idx_sessions_expires_at ON sessions (expires_at);

COMMIT;
