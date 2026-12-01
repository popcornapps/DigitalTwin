from fastapi import APIRouter, HTTPException

from app.live import service
from app.live.models import RunningBatch
from app.schemas.live_batch import (
    CreateRunningBatchRequest,
    LiveParameterPredictionOut,
    LivePredictionOut,
    ParameterAssessmentOut,
    RunningBatchSummary,
    RunningBatchTelemetryResponse,
    TelemetryReadingOut,
)
from app.state import app_state

router = APIRouter(prefix='/api/live-batches', tags=['live-batches'])


def _to_summary(batch: RunningBatch) -> RunningBatchSummary:
    return RunningBatchSummary(
        running_batch_id=batch.running_batch_id,
        plant=batch.plant,
        product=batch.product,
        status=batch.status,
        scenario_profile=batch.scenario_profile,
        drifting_parameter=batch.drifting_parameter,
        phase=batch.phase,
        started_at=batch.started_at,
        elapsed_minutes=batch.elapsed_minutes,
        target_duration_minutes=batch.target_duration_minutes,
        history_batch_id=batch.history_batch_id,
    )


@router.post('', response_model=RunningBatchSummary)
def create_batch(req: CreateRunningBatchRequest):
    try:
        batch = service.create_running_batch(req.plant, req.scenario_profile, req.drifting_parameter)
    except ValueError as e:
        raise HTTPException(status_code=409, detail=str(e))
    return _to_summary(batch)


@router.get('', response_model=list[RunningBatchSummary])
def list_batches():
    return [_to_summary(b) for b in service.list_running_batches()]


@router.get('/{running_batch_id}', response_model=RunningBatchSummary)
def get_batch(running_batch_id: str):
    batch = service.get_running_batch(running_batch_id)
    if batch is None:
        raise HTTPException(status_code=404, detail=f"'{running_batch_id}' is not a known running batch")
    return _to_summary(batch)


@router.get('/{running_batch_id}/telemetry', response_model=RunningBatchTelemetryResponse)
def get_telemetry(running_batch_id: str, since_elapsed_minutes: int | None = None):
    batch = service.get_running_batch(running_batch_id)
    if batch is None:
        raise HTTPException(status_code=404, detail=f"'{running_batch_id}' is not a known running batch")
    history = service.get_telemetry_history(running_batch_id)
    # Optional incremental fetch: the frontend polls this every few seconds
    # for as long as a batch runs, and used to re-receive the full history
    # every single time - this lets a caller ask for only what's new since
    # its last poll instead. Omitted (None) keeps the old "give me
    # everything" behavior, e.g. for a first load.
    if since_elapsed_minutes is not None:
        history = [r for r in history if r.elapsed_minutes > since_elapsed_minutes]
    points = [
        TelemetryReadingOut(
            elapsed_minutes=r.elapsed_minutes,
            recorded_at=r.recorded_at,
            phase=r.phase,
            temperature=r.temperature,
            process_pressure=r.process_pressure,
            flow_rate=r.flow_rate,
            agitator_rpm=r.agitator_rpm,
            inlet_air_humidity=r.inlet_air_humidity,
            exhaust_air_temp=r.exhaust_air_temp,
            filter_differential_pressure=r.filter_differential_pressure,
            shaker_vibration_frequency=r.shaker_vibration_frequency,
            product_bed_temp=r.product_bed_temp,
            chamber_differential_pressure=r.chamber_differential_pressure,
            ahu_damper_position=r.ahu_damper_position,
            compressed_air_pressure=r.compressed_air_pressure,
        )
        for r in history
    ]

    prediction = None
    if batch.latest_prediction is not None:
        prediction = LivePredictionOut(
            horizon_minutes=batch.latest_prediction.horizon_minutes,
            computed_at_elapsed_minutes=batch.latest_prediction.computed_at_elapsed_minutes,
            parameters=[
                LiveParameterPredictionOut(
                    key=p.key,
                    predicted=p.predicted,
                    ci_low=p.ci_low,
                    ci_high=p.ci_high,
                    alert_level=p.alert_level,
                )
                for p in batch.latest_prediction.parameters
            ],
        )

    assessments = [
        ParameterAssessmentOut(
            key=a.key,
            current_status=a.current_status,
            current_observation=a.current_observation,
            predicted_status=a.predicted_status,
            predicted_observation=a.predicted_observation,
            time_to_breach_minutes=a.time_to_breach_minutes,
            confidence=a.confidence,
            likely_root_cause=a.likely_root_cause,
            recommended_action=a.recommended_action,
            trigger_type=a.trigger_type,
            alert_summary=a.alert_summary,
            trigger_explanation=a.trigger_explanation,
            urgency=a.urgency,
            operational_impact=a.operational_impact,
            root_cause_confidence_pct=a.root_cause_confidence_pct,
            root_cause_confidence_level=a.root_cause_confidence_level,
            root_cause_confidence_explanation=a.root_cause_confidence_explanation,
            recommendation_confidence_pct=a.recommendation_confidence_pct,
            recommendation_confidence_level=a.recommendation_confidence_level,
            recommendation_confidence_explanation=a.recommendation_confidence_explanation,
            reasoning_source=a.reasoning_source,
        )
        for a in batch.latest_assessments
    ]

    return RunningBatchTelemetryResponse(batch=_to_summary(batch), points=points, prediction=prediction, assessments=assessments)


@router.post('/{running_batch_id}/stop', response_model=RunningBatchSummary)
def stop_batch(running_batch_id: str):
    batch = service.stop_running_batch(running_batch_id)
    if batch is None:
        raise HTTPException(status_code=404, detail=f"'{running_batch_id}' is not a known running batch")
    return _to_summary(batch)


@router.delete('/{running_batch_id}', response_model=RunningBatchSummary)
def delete_batch(running_batch_id: str):
    batch = service.get_running_batch(running_batch_id)  # fetch before removal, for the response body
    if batch is None:
        raise HTTPException(status_code=404, detail=f"'{running_batch_id}' is not a known running batch")
    summary = _to_summary(batch)
    result = service.delete_running_batch(running_batch_id, app_state)
    if result == 'still_running':
        raise HTTPException(status_code=400, detail=f"'{running_batch_id}' is still Running - stop it before deleting")
    return summary
