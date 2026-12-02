from datetime import datetime
from typing import Literal

from pydantic import BaseModel, Field


class DeviationAlertOut(BaseModel):
    alert_id: str
    running_batch_id: str
    plant: str
    parameter: str
    parameter_label: str
    # The enum-typed fields below use Literal to enforce the contract the
    # frontend's TS union types already assume. Only fields whose COMPLETE
    # produced value set is verified in app.live (deviation_agent/
    # alert_registry) are constrained - genuinely open-ended text stays `str`,
    # so a surprising value never turns a response into a 500.
    trigger_type: Literal['current', 'predicted', 'both']
    severity: Literal['Warning', 'Critical']
    detected_at_elapsed_minutes: int = Field(ge=0)
    created_at: datetime
    observation: str
    predicted_observation: str | None
    time_to_breach_minutes: float | None
    confidence: str | None
    likely_root_cause: str | None
    recommended_action: str | None
    status: Literal['Open', 'Resolved']  # the agent's own detection state
    resolved_at_elapsed_minutes: int | None = Field(default=None, ge=0)
    resolved_at: datetime | None = None
    # LLM reasoning layer output (app.live.llm_agent), persisted on the alert
    # at creation/material-change time so it stays stable in the AI Review Desk.
    alert_summary: str | None = None
    trigger_explanation: str | None = None
    urgency: str | None = None
    operational_impact: str | None = None
    # Deterministic, evidence-based confidence in the diagnosis/action itself
    # (see app.live.confidence) - distinct from `confidence` above, which is
    # the ML forecast's own confidence-interval-width confidence.
    root_cause_confidence_pct: int | None = Field(default=None, ge=0, le=100)
    root_cause_confidence_level: str | None = None
    root_cause_confidence_explanation: str | None = None
    recommendation_confidence_pct: int | None = Field(default=None, ge=0, le=100)
    recommendation_confidence_level: str | None = None
    recommendation_confidence_explanation: str | None = None
    # Which path actually produced the reasoning text above - 'static' or
    # 'llm' (see app.live.llm_agent.generate_alert_reasoning).
    reasoning_source: Literal['static', 'llm'] | None = None
    # The human's decision - separate from `status` (see models.DeviationAlert).
    human_decision: Literal['Acknowledged', 'Rejected'] | None = None
    human_decision_at: datetime | None = None
    # Identity of the operator who acknowledged/rejected (audit trail). None
    # until a human decides.
    decided_by: str | None = None
    # Which agent produced this alert.
    source: Literal['process_parameter', 'kpi_prediction'] = 'process_parameter'
