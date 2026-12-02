from fastapi import APIRouter, Depends, HTTPException

from app.auth import get_current_user
from app.config import PARAMETER_LABELS
from app.live.alert_registry import alert_registry
from app.live.kpi_prediction_agent import KPI_LABELS
from app.live.models import DeviationAlert
from app.schemas.alert import DeviationAlertOut


def _decider_identity(user: dict) -> str | None:
    """Prefer email as the human-readable operator identity for the audit
    trail; fall back to the stable Entra object id."""
    return user.get('email') or user.get('oid')

router = APIRouter(prefix='/api/alerts', tags=['alerts'])


def _to_out(alert: DeviationAlert) -> DeviationAlertOut:
    return DeviationAlertOut(
        alert_id=alert.alert_id,
        running_batch_id=alert.running_batch_id,
        plant=alert.plant,
        parameter=alert.parameter,
        # `parameter` holds a process-parameter key for 'process_parameter'
        # alerts, or a KPI key for 'kpi_prediction' alerts (see
        # models.DeviationAlert.source) - check both label dicts rather than
        # assuming process-parameter-only, or a KPI alert's label lookup
        # would KeyError and 500 this entire list endpoint.
        parameter_label=PARAMETER_LABELS.get(alert.parameter) or KPI_LABELS.get(alert.parameter, alert.parameter),
        trigger_type=alert.trigger_type,
        severity=alert.severity,
        detected_at_elapsed_minutes=alert.detected_at_elapsed_minutes,
        created_at=alert.created_at,
        observation=alert.observation,
        predicted_observation=alert.predicted_observation,
        time_to_breach_minutes=alert.time_to_breach_minutes,
        confidence=alert.confidence,
        likely_root_cause=alert.likely_root_cause,
        recommended_action=alert.recommended_action,
        status=alert.status,
        resolved_at_elapsed_minutes=alert.resolved_at_elapsed_minutes,
        resolved_at=alert.resolved_at,
        alert_summary=alert.alert_summary,
        trigger_explanation=alert.trigger_explanation,
        urgency=alert.urgency,
        operational_impact=alert.operational_impact,
        root_cause_confidence_pct=alert.root_cause_confidence_pct,
        root_cause_confidence_level=alert.root_cause_confidence_level,
        root_cause_confidence_explanation=alert.root_cause_confidence_explanation,
        recommendation_confidence_pct=alert.recommendation_confidence_pct,
        recommendation_confidence_level=alert.recommendation_confidence_level,
        recommendation_confidence_explanation=alert.recommendation_confidence_explanation,
        reasoning_source=alert.reasoning_source,
        human_decision=alert.human_decision,
        human_decision_at=alert.human_decision_at,
        decided_by=alert.decided_by,
        source=alert.source,
    )


@router.get('', response_model=list[DeviationAlertOut])
def list_alerts(status: str | None = None):
    return [_to_out(a) for a in alert_registry.list_alerts(status)]


@router.post('/{alert_id}/acknowledge', response_model=DeviationAlertOut)
def acknowledge_alert(alert_id: str, user: dict = Depends(get_current_user)):
    alert = alert_registry.acknowledge(alert_id, _decider_identity(user))
    if alert is None:
        raise HTTPException(status_code=404, detail=f"'{alert_id}' is not a known alert")
    return _to_out(alert)


@router.post('/{alert_id}/reject', response_model=DeviationAlertOut)
def reject_alert(alert_id: str, user: dict = Depends(get_current_user)):
    alert = alert_registry.reject(alert_id, _decider_identity(user))
    if alert is None:
        raise HTTPException(status_code=404, detail=f"'{alert_id}' is not a known alert")
    return _to_out(alert)
