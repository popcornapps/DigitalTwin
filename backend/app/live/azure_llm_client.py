"""Shared Azure OpenAI client construction for the live-batch LLM reasoning
agents (app.live.llm_agent, app.live.kpi_llm_agent) - the two were byte-for-
byte identical here except which structured-output schema they bind and
which agent name appears in the "not configured" warning. Extracted so the
thread-safety fix (double-checked locking around the one-time client
construction) only has to exist, and be correct, in one place - having it
hand-copied in two files is exactly how kpi_llm_agent.py got this fix while
llm_agent.py didn't, until that drift was caught and closed.
"""
import logging
import os
import threading

from langchain_openai import AzureChatOpenAI

logger = logging.getLogger(__name__)

try:
    from dotenv import load_dotenv
    load_dotenv()
except ImportError:
    pass

_AZURE_ENDPOINT = os.environ.get('AZURE_OPENAI_ENDPOINT')
_AZURE_API_KEY = os.environ.get('AZURE_OPENAI_API_KEY')
_AZURE_DEPLOYMENT = os.environ.get('AZURE_OPENAI_DEPLOYMENT')
_AZURE_API_VERSION = os.environ.get('AZURE_OPENAI_API_VERSION', '2024-08-01-preview')


class StructuredAzureClientFactory:
    """One instance per calling module - each gets its own lazy singleton
    client and its own lock, bound to that module's own response schema
    (passed to get_client(), not at construction time, so this class has no
    dependency on module-level definition order)."""

    def __init__(self, agent_name: str):
        self._agent_name = agent_name
        self._client = None
        self._client_init_attempted = False
        self._client_init_lock = threading.Lock()

    def get_client(self, response_schema: dict):
        """Lazy singleton - constructed on first real use, not at import
        time, so a missing/broken Azure config doesn't crash the whole
        backend at startup. Returns a LangChain chat model already bound to
        response_schema via with_structured_output - .invoke() on it
        returns a plain parsed dict (the schema isn't a Pydantic class).

        Thread-safe double-checked locking: the fast path (no lock) only
        ever sees _client_init_attempted=True once _client has its FINAL
        value (success or genuine failure) - see the lock block below - so
        a concurrent reader can never observe a half-initialized state.
        """
        if self._client_init_attempted:
            return self._client
        with self._client_init_lock:
            if self._client_init_attempted:  # another thread finished while we waited for the lock
                return self._client
            if not (_AZURE_ENDPOINT and _AZURE_API_KEY and _AZURE_DEPLOYMENT):
                logger.warning(
                    'Azure OpenAI not configured (AZURE_OPENAI_ENDPOINT/API_KEY/DEPLOYMENT) - '
                    'the %s will use its deterministic fallback reasoning.', self._agent_name,
                )
                self._client_init_attempted = True
                return None
            try:
                llm = AzureChatOpenAI(
                    azure_endpoint=_AZURE_ENDPOINT,
                    api_key=_AZURE_API_KEY,
                    api_version=_AZURE_API_VERSION,
                    azure_deployment=_AZURE_DEPLOYMENT,
                )
                # with_structured_output requires a top-level 'title' on a
                # raw JSON schema (used as the underlying function name) -
                # response_schema only carries that name nested under
                # json_schema.name, so it's added here rather than
                # duplicating/restructuring the schema itself.
                schema = {**response_schema['json_schema']['schema'], 'title': response_schema['json_schema']['name']}
                self._client = llm.with_structured_output(schema, method='json_schema', strict=True)
            except Exception:
                logger.exception('Failed to construct Azure OpenAI client - falling back to deterministic reasoning.')
                self._client = None
            self._client_init_attempted = True  # set LAST, only after _client has its final value
            return self._client
