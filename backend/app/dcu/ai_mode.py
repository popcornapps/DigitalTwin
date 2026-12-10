"""Global AI Analysis Mode switch for DCU's alert reasoning layer
(app.dcu.dcu_llm_agent) - controls whether likely_root_cause/
recommended_action/urgency/operational_impact come from the real Azure
OpenAI call or the deterministic fallback template.

Deliberately its OWN module, not an import of app.live.ai_mode - same shape
(same two modes, same STATIC default), but fully independent state. DCU's
toggle must never flip Pharma's reasoning mode or vice versa; sharing the
module would do exactly that.
"""

STATIC = 'static'
AGENT_LLM = 'agent_llm'

_VALID_MODES = (STATIC, AGENT_LLM)

# Default: Static - matches app.live.ai_mode's own default (LLM cost opt-in,
# not automatic for every alert).
_mode = STATIC


def get_mode() -> str:
    return _mode


def set_mode(mode: str) -> str:
    global _mode
    if mode not in _VALID_MODES:
        raise ValueError(f"Unknown AI mode {mode!r} - must be one of {_VALID_MODES}")
    _mode = mode
    return _mode
