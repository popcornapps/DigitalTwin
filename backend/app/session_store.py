"""Postgres-backed session store. Replaces the previous in-memory dict so
sessions survive a backend restart AND work across multiple uvicorn workers /
Container App replicas (every process reads the same `sessions` table, instead
of each having its own private dict that the others can't see).

Expiry is enforced two ways so the table can't grow unbounded:
  1. delete-on-access - get_session() deletes a row the moment it's found
     expired (an expired cookie being reused cleans itself up).
  2. a throttled periodic sweep - maybe_sweep_expired(), called from the
     scheduler tick (app.live.scheduler), DELETEs every past-expiry row on an
     interval, catching sessions that simply stop being accessed. The
     idx_sessions_expires_at index keeps that an indexed delete, not a scan.

Public interface is unchanged from the old in-memory version (create_session /
get_session / delete_session), so app.auth and app.routers.auth are untouched.
"""
import os
import secrets
import threading
import time
from datetime import datetime, timedelta, timezone

import psycopg2.extras

from app.db import connection

SESSION_TTL_SECONDS = int(float(os.environ.get('SESSION_TTL_HOURS', '8')) * 3600)

# How often maybe_sweep_expired() actually hits the DB (it's called every
# scheduler tick, which is far more often than needed for an 8h-TTL table).
_SWEEP_MIN_INTERVAL_SECONDS = int(os.environ.get('SESSION_SWEEP_INTERVAL_SECONDS', '300'))

_table_ready = False
_table_lock = threading.Lock()
_last_sweep_monotonic = 0.0
_sweep_lock = threading.Lock()


def _ensure_table() -> None:
    """Create the sessions table on first use (idempotent). Kept here as a
    lazy guard so the store works even if the schema migration
    (scripts/postgres-migration/schema_sessions.sql) hasn't been run yet."""
    global _table_ready
    if _table_ready:
        return
    with _table_lock:
        if _table_ready:
            return
        with connection() as conn, conn.cursor() as cur:
            cur.execute(
                'CREATE TABLE IF NOT EXISTS sessions ('
                '  session_id text PRIMARY KEY,'
                '  claims     jsonb NOT NULL,'
                '  expires_at timestamptz NOT NULL'
                ')'
            )
            cur.execute('CREATE INDEX IF NOT EXISTS idx_sessions_expires_at ON sessions (expires_at)')
            conn.commit()
        _table_ready = True


def create_session(claims: dict) -> str:
    _ensure_table()
    session_id = secrets.token_urlsafe(32)
    expires_at = datetime.now(timezone.utc) + timedelta(seconds=SESSION_TTL_SECONDS)
    with connection() as conn, conn.cursor() as cur:
        cur.execute(
            'INSERT INTO sessions (session_id, claims, expires_at) VALUES (%s, %s, %s)',
            (session_id, psycopg2.extras.Json(claims), expires_at),
        )
        conn.commit()
    return session_id


def get_session(session_id: str) -> dict | None:
    _ensure_table()
    with connection() as conn, conn.cursor() as cur:
        cur.execute('SELECT claims, expires_at FROM sessions WHERE session_id = %s', (session_id,))
        row = cur.fetchone()
        if row is None:
            return None
        claims, expires_at = row
        if expires_at < datetime.now(timezone.utc):
            # Expired - delete on access so a reused stale cookie self-cleans.
            cur.execute('DELETE FROM sessions WHERE session_id = %s', (session_id,))
            conn.commit()
            return None
        return claims


def delete_session(session_id: str) -> None:
    _ensure_table()
    with connection() as conn, conn.cursor() as cur:
        cur.execute('DELETE FROM sessions WHERE session_id = %s', (session_id,))
        conn.commit()


def sweep_expired() -> int:
    """DELETE every expired session; returns how many were removed. Safe to
    call anytime; used by maybe_sweep_expired()."""
    _ensure_table()
    with connection() as conn, conn.cursor() as cur:
        cur.execute('DELETE FROM sessions WHERE expires_at < %s', (datetime.now(timezone.utc),))
        deleted = cur.rowcount
        conn.commit()
    return deleted


def maybe_sweep_expired() -> int:
    """Throttled sweep for the scheduler to call every tick cheaply: only hits
    the DB once per _SWEEP_MIN_INTERVAL_SECONDS, returning 0 (no query) in
    between. Returns the number of rows deleted when it does run."""
    global _last_sweep_monotonic
    now = time.monotonic()
    with _sweep_lock:
        if now - _last_sweep_monotonic < _SWEEP_MIN_INTERVAL_SECONDS:
            return 0
        _last_sweep_monotonic = now
    return sweep_expired()
