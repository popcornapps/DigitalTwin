"""HTTP-level tests that stay hermetic by NOT booting the real app.

The real app's startup lifespan calls AppState.load(), which needs Postgres,
so we never import/boot app.main here. Instead we assemble a tiny FastAPI app
out of the real schemas and the real rate_limit dependency and exercise the
boundary behaviour end-to-end through FastAPI's own request validation:

- 422 when the request body violates the schema (empty copilot message / bad
  persona Literal) - proving the schema guards actually fire at the HTTP layer.
- 200 on a well-formed body.
- 429 once the rate_limit dependency's per-client budget is exhausted.

Requires httpx (FastAPI's TestClient dependency); it's present in this venv.
If it were missing the equivalent guarantees are still covered by
test_schemas.py and test_rate_limit.py at the function level.
"""
import unittest

try:
    from fastapi import Depends, FastAPI
    from fastapi.testclient import TestClient
    _HTTP_AVAILABLE = True
except Exception:  # pragma: no cover - httpx/starlette missing
    _HTTP_AVAILABLE = False

if _HTTP_AVAILABLE:
    from app.rate_limit import rate_limit
    from app.schemas.copilot import CopilotChatRequest

    def _build_app() -> FastAPI:
        app = FastAPI()
        limiter = rate_limit(max_requests=2, window_seconds=60)

        @app.get('/health')
        def health():
            return {'status': 'ok'}

        @app.post('/copilot/chat')
        def chat(body: CopilotChatRequest):
            # No LLM call - just echo validated fields, proving the body passed
            # schema validation at the boundary.
            return {'persona': body.persona, 'len': len(body.message)}

        @app.post('/limited', dependencies=[Depends(limiter)])
        def limited():
            return {'ok': True}

        return app


@unittest.skipUnless(_HTTP_AVAILABLE, 'httpx/FastAPI TestClient not available')
class RouteTest(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        cls.client = TestClient(_build_app())

    def test_health_ok(self):
        resp = self.client.get('/health')
        self.assertEqual(resp.status_code, 200)
        self.assertEqual(resp.json(), {'status': 'ok'})

    def test_copilot_empty_message_is_422(self):
        resp = self.client.post('/copilot/chat', json={'message': ''})
        self.assertEqual(resp.status_code, 422)

    def test_copilot_bad_persona_is_422(self):
        resp = self.client.post('/copilot/chat', json={'message': 'hi', 'persona': 'Hacker'})
        self.assertEqual(resp.status_code, 422)

    def test_copilot_valid_body_is_200(self):
        resp = self.client.post('/copilot/chat', json={'message': 'hello', 'persona': 'Plant Manager'})
        self.assertEqual(resp.status_code, 200)
        self.assertEqual(resp.json(), {'persona': 'Plant Manager', 'len': 5})

    def test_rate_limited_route_returns_429_after_budget(self):
        self.assertEqual(self.client.post('/limited').status_code, 200)
        self.assertEqual(self.client.post('/limited').status_code, 200)
        resp = self.client.post('/limited')  # 3rd call for this test client IP
        self.assertEqual(resp.status_code, 429)
        self.assertIn('Retry-After', resp.headers)


if __name__ == '__main__':
    unittest.main()
