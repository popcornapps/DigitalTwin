from typing import Literal

from pydantic import BaseModel

# The only two AI modes (see app.live.ai_mode). Constraining the request at the
# schema boundary means an invalid value is a clean 422 (and self-documents in
# the OpenAPI schema) instead of being validated later in business logic.
AIMode = Literal['static', 'agent_llm']


class AIModeOut(BaseModel):
    mode: AIMode


class AIModeIn(BaseModel):
    mode: AIMode


class TickIntervalOut(BaseModel):
    # Real seconds of wall-clock time per simulated minute (see
    # app.live.config.TICK_INTERVAL_SECONDS) - exposed so the frontend can
    # display the actual live-update cadence instead of a hardcoded, driftable
    # duplicate of this same number.
    tick_interval_seconds: float
