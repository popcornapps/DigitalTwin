"""Postgres connection helper for the incremental CSV -> Postgres backend
cutover (see scripts/postgres-migration/). Tables move over one at a time;
this is the one shared connection point every migrated table's loader uses.

Two primitives are exposed:

- get_connection(): a brand-new standalone connection the caller owns and
  MUST close itself (used by one-shot loaders during AppState.load() and by
  history_writer, which already close in a finally). Now hardened with a
  connect timeout, a per-session statement timeout, and a short connect
  retry so a briefly-unreachable DB fails fast instead of hanging, and
  survives a momentary blip at startup.

- connection(): a pooled context manager that borrows a connection from a
  shared pool and ALWAYS returns it (and rolls back any uncommitted work)
  on exit. This is what high-frequency, per-tick callers (app.live.
  alert_registry) use - `with get_connection() as conn` only ends the
  TRANSACTION, not the connection, which is how those callers were leaking
  a connection on every call and exhausting Postgres' max_connections.
"""
import logging
import os
import threading
import time
from contextlib import contextmanager

import psycopg2
from psycopg2 import pool as pg_pool
from dotenv import load_dotenv

load_dotenv()

logger = logging.getLogger(__name__)

DATABASE_URL = os.environ.get('DATABASE_URL')

# How long to wait for a TCP+auth handshake before giving up, and how long a
# single query may run before Postgres cancels it. Both are overridable via
# env so prod can tune them without a code change.
_CONNECT_TIMEOUT_SECONDS = int(os.environ.get('DB_CONNECT_TIMEOUT_SECONDS', '10'))
_STATEMENT_TIMEOUT_MS = int(os.environ.get('DB_STATEMENT_TIMEOUT_MS', '30000'))
_POOL_MIN = int(os.environ.get('DB_POOL_MIN', '1'))
_POOL_MAX = int(os.environ.get('DB_POOL_MAX', '10'))

# A momentarily-down DB (restart, failover, transient network blip) shouldn't
# take the first caller down with it - retry a couple of times with a short
# escalating backoff before surfacing the error.
_CONNECT_RETRIES = 3
_CONNECT_BACKOFF_SECONDS = 0.5

# connect_timeout caps the handshake; `options` sets a per-connection
# statement_timeout so no single query can hang a worker indefinitely.
_CONNECT_KWARGS = dict(
    connect_timeout=_CONNECT_TIMEOUT_SECONDS,
    options=f'-c statement_timeout={_STATEMENT_TIMEOUT_MS}',
)

_pool: pg_pool.ThreadedConnectionPool | None = None
_pool_lock = threading.Lock()


def _require_url() -> str:
    if not DATABASE_URL:
        raise RuntimeError(
            'DATABASE_URL is not set - required now that some tables read from Postgres. '
            'Add it to backend/.env.'
        )
    return DATABASE_URL


def _connect_with_retry() -> 'psycopg2.extensions.connection':
    url = _require_url()
    last_exc: Exception | None = None
    for attempt in range(1, _CONNECT_RETRIES + 1):
        try:
            return psycopg2.connect(url, **_CONNECT_KWARGS)
        except psycopg2.OperationalError as exc:
            last_exc = exc
            if attempt < _CONNECT_RETRIES:
                time.sleep(_CONNECT_BACKOFF_SECONDS * attempt)
                logger.warning('DB connect attempt %d/%d failed, retrying...', attempt, _CONNECT_RETRIES)
    raise last_exc  # type: ignore[misc]


def get_connection():
    """A fresh standalone connection - the CALLER owns closing it (close() in
    a finally). Hardened with a connect timeout, statement timeout, and
    connect retry; see module docstring for when to use this vs connection()."""
    return _connect_with_retry()


def _get_pool() -> pg_pool.ThreadedConnectionPool:
    """Lazily build the shared pool on first use (never at import time) so a
    DB that's unreachable at startup doesn't crash the whole backend on
    import - the first real caller gets the (retried) error instead."""
    global _pool
    if _pool is not None:
        return _pool
    with _pool_lock:
        if _pool is None:
            _require_url()
            last_exc: Exception | None = None
            for attempt in range(1, _CONNECT_RETRIES + 1):
                try:
                    _pool = pg_pool.ThreadedConnectionPool(
                        _POOL_MIN, _POOL_MAX, DATABASE_URL, **_CONNECT_KWARGS
                    )
                    break
                except psycopg2.OperationalError as exc:
                    last_exc = exc
                    if attempt < _CONNECT_RETRIES:
                        time.sleep(_CONNECT_BACKOFF_SECONDS * attempt)
                        logger.warning('DB pool init attempt %d/%d failed, retrying...', attempt, _CONNECT_RETRIES)
            if _pool is None:
                raise last_exc  # type: ignore[misc]
        return _pool


@contextmanager
def connection():
    """Borrow a connection from the shared pool and ALWAYS return it on exit -
    unlike `with get_connection() as conn`, which only ends the transaction
    and leaks the connection. Rolls back any uncommitted work before returning
    the connection to the pool, so a read that never committed can't leave the
    pooled connection idle-in-transaction holding locks. Callers still commit
    their own writes explicitly, exactly as before."""
    pool = _get_pool()
    conn = pool.getconn()
    try:
        yield conn
    except Exception:
        try:
            conn.rollback()
        except Exception:
            logger.warning('Rollback failed while returning pooled connection', exc_info=True)
        raise
    else:
        # Clear any uncommitted/idle transaction (committed writes are a
        # no-op here); keeps reused pooled connections clean.
        try:
            conn.rollback()
        except Exception:
            logger.warning('Rollback-on-return failed for pooled connection', exc_info=True)
    finally:
        pool.putconn(conn)
