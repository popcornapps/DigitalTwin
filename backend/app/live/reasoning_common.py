"""Shared helpers for the two live-reasoning agents (app.live.llm_agent for
process-parameter deviations, app.live.kpi_llm_agent for KPI predictions).

These two agents are deliberately separate (different prompts, schemas, and
output fields), but a few pieces are genuinely identical and were previously
hand-copied in both files - which is exactly how they drifted out of sync once
before (the Langfuse/thread-safety fixes landed in one but not the other until
caught). Keeping the shared bits here means an edit happens once, in one place:

- URGENCY_LEVELS: the fixed urgency vocabulary both agents emit and validate.
- build_langfuse_callbacks: best-effort tracing, isolated so a Langfuse outage
  never degrades real reasoning to the static fallback.
- validate_llm_output: the urgency-enum + required-fields check both apply
  before accepting a model response (each passes its OWN field set).
"""
import logging

URGENCY_LEVELS = [
    'Immediate Action Required',
    'Action Recommended Soon',
    'Monitor Closely',
    'Informational Only',
]


def build_langfuse_callbacks(seed: str, logger: logging.Logger) -> list:
    """Build the Langfuse callback list for one reasoning call, BEST-EFFORT: a
    tracing outage (bad key, Langfuse unreachable) returns [] and is logged,
    never raised - so observability being down can't be mistaken for an Azure
    failure. `seed` groups every call for one batch under a single trace."""
    try:
        from langfuse import get_client
        from langfuse.langchain import CallbackHandler
        trace_id = get_client().create_trace_id(seed=seed)
        return [CallbackHandler(trace_context={'trace_id': trace_id})]
    except Exception:
        logger.warning('Langfuse tracing unavailable; continuing without it.', exc_info=True)
        return []


def validate_llm_output(parsed: dict, output_fields) -> None:
    """Raise ValueError if the model response has an out-of-vocabulary urgency
    or is missing any of `output_fields` (each agent passes its own set)."""
    if parsed.get('urgency') not in URGENCY_LEVELS:
        raise ValueError(f"model returned an invalid urgency value: {parsed.get('urgency')!r}")
    missing = [field for field in output_fields if field not in parsed]
    if missing:
        raise ValueError(f'model response missing required fields: {missing}')
