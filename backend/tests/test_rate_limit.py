"""Tests for app.rate_limit._FixedWindowLimiter and the rate_limit() FastAPI
dependency.

The limiter is the cost/DoS guard in front of the LLM endpoints, so the two
properties that matter are pinned: it allows up to N requests in a window then
raises HTTPException(429), and it counts per-key (one noisy client can't use
up another client's budget). A fake clock (monotonic patched) keeps the
window-expiry test fast and deterministic - no real sleeping.
"""
import unittest
from unittest.mock import patch

from fastapi import HTTPException

from app.rate_limit import _FixedWindowLimiter, rate_limit


class FixedWindowLimiterTest(unittest.TestCase):
    def test_allows_up_to_max_then_raises_429(self):
        limiter = _FixedWindowLimiter(max_requests=3, window_seconds=60)
        for _ in range(3):
            limiter.check('1.2.3.4')  # first 3 allowed
        with self.assertRaises(HTTPException) as ctx:
            limiter.check('1.2.3.4')  # 4th rejected
        self.assertEqual(ctx.exception.status_code, 429)

    def test_429_has_retry_after_header(self):
        limiter = _FixedWindowLimiter(max_requests=1, window_seconds=60)
        limiter.check('k')
        with self.assertRaises(HTTPException) as ctx:
            limiter.check('k')
        self.assertIn('Retry-After', ctx.exception.headers)

    def test_limit_is_per_key(self):
        limiter = _FixedWindowLimiter(max_requests=2, window_seconds=60)
        limiter.check('client-a')
        limiter.check('client-a')  # client-a now at its cap
        # A different client has its own independent budget.
        limiter.check('client-b')
        limiter.check('client-b')
        with self.assertRaises(HTTPException):
            limiter.check('client-a')  # only client-a is over
        with self.assertRaises(HTTPException):
            limiter.check('client-b')

    def test_window_expiry_frees_budget(self):
        limiter = _FixedWindowLimiter(max_requests=1, window_seconds=60)
        with patch('app.rate_limit.time.monotonic') as clock:
            clock.return_value = 1000.0
            limiter.check('k')  # fills the window
            with self.assertRaises(HTTPException):
                limiter.check('k')
            # Advance past the window: the old hit ages out, budget restored.
            clock.return_value = 1000.0 + 61
            limiter.check('k')  # no raise


class _FakeClient:
    def __init__(self, host):
        self.host = host


class _FakeRequest:
    def __init__(self, host):
        self.client = _FakeClient(host) if host else None


class RateLimitDependencyTest(unittest.TestCase):
    def test_dependency_enforces_per_ip(self):
        dep = rate_limit(max_requests=2, window_seconds=60)
        req = _FakeRequest('10.0.0.1')
        dep(req)
        dep(req)
        with self.assertRaises(HTTPException) as ctx:
            dep(req)
        self.assertEqual(ctx.exception.status_code, 429)

    def test_dependency_handles_missing_client(self):
        # request.client can be None; the dependency buckets those under
        # 'unknown' rather than crashing.
        dep = rate_limit(max_requests=1, window_seconds=60)
        dep(_FakeRequest(None))
        with self.assertRaises(HTTPException):
            dep(_FakeRequest(None))


if __name__ == '__main__':
    unittest.main()
