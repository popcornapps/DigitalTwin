from datetime import datetime
from typing import Literal

from pydantic import BaseModel, field_validator


class RunningBatchSummary(BaseModel):
    running_batch_id: str
    plant: str
    product: str
    status: str
    scenario_profile: str
    drifting_parameter: str | None
    phase: str
    started_at: datetime
    elapsed_minutes: int
    target_duration_minutes: int
    # Set once this batch has been persisted to historical batches/batch_kpis
    # (see app.live.history_writer) - the same real batch_id it now shares
    # with the historical record, e.g. "PAR-120". None if never persisted
    # (still Running/Stopped).
    history_batch_id: str | None = None


class TelemetryReadingOut(BaseModel):
    elapsed_minutes: int
    recorded_at: datetime
    phase: str
    temperature: float
    process_pressure: float
    flow_rate: float
    agitator_rpm: float
    inlet_air_humidity: float
    exhaust_air_temp: float
    filter_differential_pressure: float
    shaker_vibration_frequency: float
    product_bed_temp: float
    chamber_differential_pressure: float
    ahu_damper_position: float
    compressed_air_pressure: float


class LiveParameterPredictionOut(BaseModel):
    key: str
    predicted: float
    ci_low: float
    ci_high: float
    alert_level: str


class LivePredictionOut(BaseModel):
    horizon_minutes: int
    computed_at_elapsed_minutes: int
    parameters: list[LiveParameterPredictionOut]


class ParameterAssessmentOut(BaseModel):
    key: str
    current_status: str
    current_observation: str
    predicted_status: str | None
    predicted_observation: str | None
    time_to_breach_minutes: float | None
    confidence: str | None
    likely_root_cause: str | None
    recommended_action: str | None
    trigger_type: str | None
    # LLM reasoning layer output (app.live.llm_agent) - None until trigger_type is set.
    alert_summary: str | None = None
    trigger_explanation: str | None = None
    urgency: str | None = None
    operational_impact: str | None = None
    # Deterministic, evidence-based confidence in the diagnosis/action itself
    # (see app.live.confidence) - distinct from `confidence` above, which is
    # the ML forecast's own confidence-interval-width confidence.
    root_cause_confidence_pct: int | None = None
    root_cause_confidence_level: str | None = None
    root_cause_confidence_explanation: str | None = None
    recommendation_confidence_pct: int | None = None
    recommendation_confidence_level: str | None = None
    recommendation_confidence_explanation: str | None = None
    # Which path actually produced the reasoning text above - 'static' or
    # 'llm' (see app.live.llm_agent.generate_alert_reasoning).
    reasoning_source: str | None = None


class RunningBatchTelemetryResponse(BaseModel):
    batch: RunningBatchSummary
    points: list[TelemetryReadingOut]
    # None until 30+ minutes of history exist for this batch - no fabricated
    # placeholder forecast in that window, per the design's honesty rule.
    prediction: LivePredictionOut | None = None
    # Process Parameter Deviation Agent output - one entry per parameter,
    # empty list until there's a first reading to assess.
    assessments: list[ParameterAssessmentOut] = []


class CreateRunningBatchRequest(BaseModel):
    plant: str
    # Must match app.live.simulator.SEVERITY_MULTIPLIER's keys exactly - an
    # unrecognized value used to reach that dict with no .get() fallback,
    # raising an uncaught KeyError (500) instead of a clean validation error.
    # Pydantic rejects anything outside this set with a 422 before it ever
    # reaches the simulator.
    scenario_profile: Literal['Normal', 'Warning', 'Critical'] = 'Normal'
    drifting_parameter: str | None = None

    # The UI only ever sends values from its plant/parameter dropdowns, but the
    # API itself accepted any string: an unknown plant or a misspelled
    # drifting_parameter is silently a no-op in the simulator (the batch gets
    # labelled Warning/Critical but never actually drifts). Validate against the
    # real sets so a bad direct/automated call is a clean 422, not a silent
    # mislabeled batch. (Imported lazily to avoid any schema<->config import
    # ordering surprises.)
    @field_validator('plant')
    @classmethod
    def _validate_plant(cls, v: str) -> str:
        from app.live import config
        if v not in config.PLANTS:
            raise ValueError(f'unknown plant: {v!r}')
        return v

    @field_validator('drifting_parameter')
    @classmethod
    def _validate_drifting_parameter(cls, v: str | None) -> str | None:
        if v is None:
            return v
        from app.live import config
        if v not in config.PARAMETER_KEYS:
            raise ValueError(f'unknown drifting_parameter: {v!r}')
        return v
