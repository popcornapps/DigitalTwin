"""Tiny in-process rate limiter - a fixed-window per-client cap used as a
FastAPI dependency. No external dependency (no slowapi/Redis): this is a
single-process POC, same tradeoff app.session_store / conversation_store
already accept. For a multi-replica deploy this should move to a shared store
(Redis) so the limit is enforced across replicas, not per-process.

Usage:
    limiter = rate_limit(max_requests=20, window_seconds=60)
    @router.post('/chat', dependencies=[Depends(limiter)])
    def chat(...): ...
"""
import threading
import time
from collections import defaultdict, deque

from fastapi import Request, HTTPException


class _FixedWindowLimiter:
    def __init__(self, max_requests: int, window_seconds: float):
        self._max = max_requests
        self._window = window_seconds
        self._hits: dict[str, deque] = defaultdict(deque)
        self._lock = threading.Lock()

    def check(self, key: str) -> None:
        now = time.monotonic()
        with self._lock:
            dq = self._hits[key]
            # Drop timestamps that have aged out of the window.
            while dq and dq[0] <= now - self._window:
                dq.popleft()
            if len(dq) >= self._max:
                retry_after = int(self._window - (now - dq[0])) + 1
                raise HTTPException(
                    status_code=429,
                    detail='Too many requests - please slow down and try again shortly.',
                    headers={'Retry-After': str(retry_after)},
                )
            dq.append(now)
            # Keep the dict from growing unbounded across many one-off clients:
            # once a client's window is fully empty it's removed on next sweep.
            if not dq:
                del self._hits[key]


def rate_limit(max_requests: int, window_seconds: float):
    """Returns a FastAPI dependency that allows at most `max_requests` per
    `window_seconds` per client IP, raising 429 (with Retry-After) past that."""
    limiter = _FixedWindowLimiter(max_requests, window_seconds)

    def dependency(request: Request) -> None:
        client = request.client.host if request.client else 'unknown'
        limiter.check(client)

    return dependency
