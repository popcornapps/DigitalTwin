"""FastAPI router for the DCU subsystem - prefix /api/dcu. Independent of
app.routers.live_batches/alerts - no shared schemas, no shared service calls.

Plain dicts/dataclasses are returned directly (no pydantic response models) -
POC-level; FastAPI's default jsonable_encoder serializes dataclasses and
datetimes fine without one. Telemetry's `parameters` field is a generic
{key: value} map (not 12 named fields) since different DCU entities expose
different parameter subsets - see app.dcu.config's grouping.
"""
from dataclasses import asdict

from fastapi import APIRouter, Depends, HTTPException
from fastapi.responses import StreamingResponse

from app.db import connection
from app.dcu import ai_mode, config, golden_reference, kpi_prediction, kpi_service, parameter_prediction
from app.dcu.alert_service import dcu_alert_registry
from app.dcu.copilot import service as copilot_service
from app.dcu.registry import VALID_FORCED_FAULTS, dcu_registry
from app.rate_limit import rate_limit
from app.schemas.dcu_copilot import DcuCopilotChatRequest

router = APIRouter(prefix='/api/dcu', tags=['dcu'])

# Same reasoning/limits as Pharma's own copilot rate limit (app.routers.
# copilot) - a separate limiter instance, so DCU users and Pharma users are
# capped independently of each other.
_dcu_chat_rate_limit = rate_limit(max_requests=20, window_seconds=60)


@router.get('/units')
def list_units():
    """Backed by the registry's live unit list (DcuRegistry.all_unit_ids),
    not static config - reflects any unit created via POST /units below.
    Same response shape as before (plain list[str]) so every existing caller
    (unit dropdowns on Process Monitoring / KPI Overview) needs no changes."""
    return dcu_registry.all_unit_ids()


@router.get('/units/detail')
def list_units_detail():
    """Settings-page view: each unit plus whether it's deletable ('manual')
    or protected ('auto', seeded at startup)."""
    return [{'unit_id': uid, 'source': dcu_registry.unit_source(uid)} for uid in dcu_registry.all_unit_ids()]


@router.post('/units')
def create_unit(body: dict | None = None):
    """Settings-page "Create New DCU" control - mirrors Pharma's Create
    Batch: a brand-new, fully independent unit (own furnace/fractionator/2
    drums/telemetry/cycles/alerts/KPIs/ML predictions), auto-assigned the
    next 'DCU-N' id. Both drum faults are optional - omit either (or both)
    for a normal/random start, same as leaving Pharma's scenario profile on
    'Normal'."""
    body = body or {}
    try:
        unit_id = dcu_registry.create_unit(
            drum_a_fault=body.get('drum_a_fault') or None, drum_b_fault=body.get('drum_b_fault') or None,
        )
    except ValueError as e:
        raise HTTPException(status_code=422, detail=str(e))
    return {'unit_id': unit_id, 'entities': dcu_registry.list_entities(unit_id)}


@router.delete('/units/{unit_id}')
def delete_unit(unit_id: str):
    """Only a manually-created unit can be deleted - DcuRegistry.delete_unit
    raises ValueError (-> 400) for an auto-seeded unit or one that's the
    active Golden Cycle's source."""
    try:
        dcu_registry.delete_unit(unit_id)
    except ValueError as e:
        raise HTTPException(status_code=400, detail=str(e))
    return {'deleted': unit_id}


@router.get('/faults')
def list_forceable_faults():
    """The fault labels the drum simulator actually branches on (app.dcu.
    registry.VALID_FORCED_FAULTS) - the only ones that can be forced onto a
    drum's next cycle via force_drum_fault below. 'Off-spec Coke' is NOT
    included - it's a post-hoc relabel applied when a lab result happens to
    come back off-spec, not a selectable simulator input."""
    return sorted(VALID_FORCED_FAULTS)


@router.post('/entities/{drum_id}/force-fault')
def force_drum_fault(drum_id: str, body: dict):
    """Settings-page control: forces a specific fault onto this drum's NEXT
    cycle (one-shot - consumed the moment that cycle starts, see
    DcuRegistry.force_next_fault/_start_new_cycle). Never affects the
    currently-running cycle, since drum cycles auto-start/restart on their
    own with no gap for a human to fill otherwise."""
    fault_label = body.get('fault_label')
    entities = {e['entity_id']: e for e in dcu_registry.list_entities()}
    if entities.get(drum_id, {}).get('kind') != 'drum':
        raise HTTPException(status_code=400, detail='Fault injection is only available for drum entities')
    try:
        dcu_registry.force_next_fault(drum_id, fault_label)
    except ValueError as e:
        raise HTTPException(status_code=422, detail=str(e))
    return {'drum_id': drum_id, 'forced_fault': fault_label}


@router.get('/ai-mode')
def get_ai_mode():
    """DCU's OWN AI Analysis Mode toggle (app.dcu.ai_mode) - independent of
    Pharma's /api/ai-mode; flipping this never affects Pharma's reasoning
    mode or vice versa."""
    return {'mode': ai_mode.get_mode()}


@router.post('/ai-mode')
def set_ai_mode(body: dict):
    mode = body.get('mode')
    try:
        return {'mode': ai_mode.set_mode(mode)}
    except ValueError as e:
        raise HTTPException(status_code=422, detail=str(e))


@router.post('/copilot/chat', dependencies=[Depends(_dcu_chat_rate_limit)])
def copilot_chat(req: DcuCopilotChatRequest):
    """Streaming chat with the DCU AI Assistant (app.dcu.copilot) -
    independent of Pharma's /api/copilot/chat (own agent, own tools, own
    conversation store). conversation_id is resolved up front so it can go
    out as a response header before the streamed reply body starts."""
    conv_id = copilot_service.resolve_conversation_id(req.conversation_id)
    client_history = [turn.model_dump() for turn in req.history]
    return StreamingResponse(
        copilot_service.stream_chat_message(conv_id, req.persona, req.drum_id, req.message, client_history),
        media_type='text/plain',
        headers={'X-Conversation-Id': conv_id},
    )


@router.get('/entities')
def list_entities(unit_id: str | None = None):
    return dcu_registry.list_entities(unit_id)


@router.get('/parameters/config')
def parameter_config():
    # Real min/max from the Golden Cycle's own recorded filling-phase
    # telemetry (app.dcu.golden_reference) - not a hand-written static guess.
    # Falls back to an empty range only if no Golden Cycle is on record yet.
    filling_range = golden_reference.get_phase_range('filling') or {}
    return [
        {
            'key': key,
            'label': config.PARAMETER_LABELS[key],
            'unit': config.PARAMETER_UNITS[key],
            'source_type': config.PARAMETER_SOURCE_TYPE[key],
            'reference_range': (
                {'min': filling_range[key][0], 'max': filling_range[key][1]}
                if key in filling_range else None
            ),
        }
        for key in config.ALL_PARAMETER_KEYS
    ]


@router.get('/entities/{entity_id}/telemetry')
def entity_telemetry(entity_id: str, since_elapsed_minutes: int = -1):
    entities = {e['entity_id']: e for e in dcu_registry.list_entities()}
    if entity_id not in entities:
        raise HTTPException(status_code=404, detail=f"'{entity_id}' is not a known DCU entity")

    readings = dcu_registry.get_recent_telemetry(entity_id, since_elapsed_minutes)
    points = [
        {
            'elapsed_minutes': r.elapsed_minutes,
            'recorded_at': r.recorded_at,
            'parameters': {key: getattr(r, key) for key in config.ALL_PARAMETER_KEYS if getattr(r, key) is not None},
        }
        for r in readings
    ]

    latest_ml_prediction = None
    if entities[entity_id]['kind'] == 'drum':
        with connection() as conn, conn.cursor() as cur:
            cur.execute(
                'SELECT predicted_class, class_probabilities, predicted_at, model_version FROM dcu_ml_predictions '
                'WHERE entity_id = %s ORDER BY predicted_at DESC LIMIT 1',
                (entity_id,),
            )
            row = cur.fetchone()
        if row:
            latest_ml_prediction = {
                'predicted_class': row[0], 'class_probabilities': row[1], 'predicted_at': row[2], 'model_version': row[3],
            }

    assessments = [
        {
            'parameter': a.parameter, 'source': a.source, 'trigger_type': a.trigger_type, 'severity': a.severity,
            'observation': a.observation, 'predicted_observation': a.predicted_observation,
            'time_to_breach_minutes': a.time_to_breach_minutes, 'confidence': a.confidence,
            'likely_root_cause': a.likely_root_cause, 'recommended_action': a.recommended_action,
            'urgency': a.urgency, 'operational_impact': a.operational_impact, 'reasoning_source': a.reasoning_source,
        }
        for a in dcu_alert_registry.list_alerts('Open')
        if a.entity_id == entity_id and a.source in ('dcu_parameter', 'dcu_ml_classifier')
    ]

    return {
        'entity': entities[entity_id], 'points': points, 'latest_ml_prediction': latest_ml_prediction,
        'assessments': assessments,
    }


@router.get('/entities/{entity_id}/golden-context')
def golden_context(entity_id: str, since_elapsed_minutes: int = -1):
    """The Golden Cycle's own recorded reading (own params + furnace/
    fractionator) at the phase-relative point(s) equivalent to where this
    drum currently is (or has been) in ITS OWN cycle - see
    app.dcu.golden_reference. This IS the "Golden Cycle" comparison the
    frontend overlays against the live trend; only drums have a cycle
    concept worth comparing, so Furnace-01/Fractionator-01 aren't supported
    here.

    Returns a LIST of points for every minute from since_elapsed_minutes+1
    through the drum's current elapsed time (default since_elapsed_minutes=
    -1 returns the drum's FULL history so far) - this lets the frontend
    batch-backfill its whole chart in one call, rather than accumulating one
    point per live poll (which only ever covered time elapsed AFTER the page
    was opened, leaving the gold line missing for everything earlier)."""
    entities = {e['entity_id']: e for e in dcu_registry.list_entities()}
    if entities.get(entity_id, {}).get('kind') != 'drum':
        raise HTTPException(status_code=400, detail='Golden/no-fault reference is only available for drum entities')
    cycle = dcu_registry.get_cycle(entity_id)
    boundaries = dcu_registry.get_phase_boundaries(entity_id)
    if cycle is None or boundaries is None:
        return {'points': []}
    minutes = list(range(since_elapsed_minutes + 1, cycle.elapsed_minutes + 1))
    series = golden_reference.get_reference_series(boundaries, minutes) if minutes else {}
    points = [{'elapsed_minutes': m, 'parameters': series[m]} for m in sorted(series)]
    return {'points': points}


@router.get('/kpis')
def kpis(unit_id: str | None = None):
    drum_ids = [d for d in dcu_registry.all_drum_ids() if not unit_id or d.startswith(f'{unit_id}-')]
    return {
        'plant': kpi_service.plant_wide_snapshot(unit_id),
        'by_drum': {drum_id: kpi_service.per_drum_snapshot(drum_id) for drum_id in drum_ids},
        'kpi_by_period': {period: kpi_service.kpi_for_period(period, unit_id) for period in kpi_service.PERIODS},
    }


@router.get('/cycles')
def list_cycles(drum_id: str | None = None, unit_id: str | None = None, limit: int = 50):
    query = (
        'SELECT cycle_id, drum_id, unit_id, cycle_number, phase, status, started_at, completed_at, '
        'target_duration_minutes, elapsed_minutes, fault_label, fresh_feed_processed_tons, coke_produced_tons '
        'FROM dcu_drum_cycles'
    )
    conditions: list[str] = []
    params: tuple = ()
    if drum_id:
        conditions.append('drum_id = %s')
        params = (*params, drum_id)
    if unit_id:
        conditions.append('unit_id = %s')
        params = (*params, unit_id)
    if conditions:
        query += ' WHERE ' + ' AND '.join(conditions)
    query += ' ORDER BY started_at DESC LIMIT %s'
    params = (*params, limit)
    with connection() as conn, conn.cursor() as cur:
        cur.execute(query, params)
        columns = [desc[0] for desc in cur.description]
        rows = cur.fetchall()
    return [dict(zip(columns, row)) for row in rows]


@router.get('/cycles/{cycle_id}')
def get_cycle(cycle_id: str):
    with connection() as conn, conn.cursor() as cur:
        cur.execute(
            'SELECT cycle_id, drum_id, unit_id, cycle_number, phase, status, started_at, completed_at, '
            'target_duration_minutes, elapsed_minutes, fault_label, fresh_feed_processed_tons, coke_produced_tons '
            'FROM dcu_drum_cycles WHERE cycle_id = %s',
            (cycle_id,),
        )
        columns = [desc[0] for desc in cur.description]
        row = cur.fetchone()
        if row is None:
            raise HTTPException(status_code=404, detail=f"'{cycle_id}' is not a known DCU cycle")
        cycle = dict(zip(columns, row))

        cur.execute(
            'SELECT sulphur_pct, metals_ppm, vcm_pct, moisture_pct, off_spec, measured_at '
            'FROM dcu_lab_results WHERE cycle_id = %s',
            (cycle_id,),
        )
        lab_row = cur.fetchone()
        lab_result = (
            dict(zip(['sulphur_pct', 'metals_ppm', 'vcm_pct', 'moisture_pct', 'off_spec', 'measured_at'], lab_row))
            if lab_row else None
        )

        cur.execute(
            'SELECT predicted_class, class_probabilities, predicted_at FROM dcu_ml_predictions '
            'WHERE cycle_id = %s ORDER BY predicted_at DESC LIMIT 1',
            (cycle_id,),
        )
        pred_row = cur.fetchone()
        latest_ml_prediction = (
            dict(zip(['predicted_class', 'class_probabilities', 'predicted_at'], pred_row)) if pred_row else None
        )

    return {'cycle': cycle, 'lab_result': lab_result, 'latest_ml_prediction': latest_ml_prediction}


@router.get('/cycles/{cycle_id}/telemetry')
def get_cycle_telemetry(cycle_id: str):
    """Full recorded telemetry for ONE completed cycle, same
    elapsed_minutes-merged-across-entities shape as /golden-cycle's own
    'points' (deliberately a separate, duplicated query rather than a shared
    helper, so nothing here can ever affect /golden-cycle's own logic) - used
    by the Cycle Explorer's side-by-side comparison to plot an arbitrary
    completed cycle's trend next to the Golden Cycle's. Live-completed
    cycles only persist their OWN drum's telemetry at completion time
    (furnace/fractionator readings are flushed on a separate continuous
    schedule, not tagged with this drum's cycle_id) - so for those, only the
    4 drum parameters will be populated here; that is correct, not a bug."""
    with connection() as conn, conn.cursor() as cur:
        cur.execute('SELECT 1 FROM dcu_drum_cycles WHERE cycle_id = %s', (cycle_id,))
        if cur.fetchone() is None:
            raise HTTPException(status_code=404, detail=f"'{cycle_id}' is not a known DCU cycle")

        cur.execute(
            'SELECT elapsed_minutes, {} FROM dcu_telemetry WHERE cycle_id = %s ORDER BY elapsed_minutes'.format(
                ', '.join(config.ALL_PARAMETER_KEYS)
            ),
            (cycle_id,),
        )
        tele_columns = [desc[0] for desc in cur.description]
        merged: dict[int, dict] = {}
        for tele_row in cur.fetchall():
            values = dict(zip(tele_columns, tele_row))
            elapsed = values.pop('elapsed_minutes')
            bucket = merged.setdefault(elapsed, {})
            bucket.update({k: v for k, v in values.items() if v is not None})
        points = [{'elapsed_minutes': elapsed, 'parameters': params} for elapsed, params in sorted(merged.items())]

    return {'points': points}


@router.get('/entities/{entity_id}/parameter-prediction')
def get_parameter_prediction(entity_id: str):
    """30-min-ahead forecast for whichever of the 12 parameters this entity
    owns - see app.dcu.parameter_prediction. Independent of the fault
    classifier's own prediction (latest_ml_prediction, above)."""
    entities = {e['entity_id']: e for e in dcu_registry.list_entities()}
    if entity_id not in entities:
        raise HTTPException(status_code=404, detail=f"'{entity_id}' is not a known DCU entity")
    entity = entities[entity_id]
    parameters = parameter_prediction.predict_for_entity(entity_id, entity['kind'], entity['unit_id'])
    return {'available': parameters is not None, 'parameters': parameters}


@router.get('/entities/{drum_id}/kpi-prediction')
def get_kpi_prediction(drum_id: str):
    """Predicted final-cycle KPIs for this drum's CURRENT cycle - see
    app.dcu.kpi_prediction. Drums only (a furnace/fractionator has no single
    cycle outcome to forecast)."""
    entities = {e['entity_id']: e for e in dcu_registry.list_entities()}
    if entities.get(drum_id, {}).get('kind') != 'drum':
        raise HTTPException(status_code=400, detail='KPI prediction is only available for drum entities')
    kpis = kpi_prediction.predict_final_kpis(drum_id)
    if kpis is not None:
        for a in dcu_alert_registry.list_alerts('Open'):
            if a.entity_id == drum_id and a.source == 'dcu_kpi_prediction' and a.parameter in kpis:
                kpis[a.parameter]['assessment'] = {
                    'severity': a.severity, 'observation': a.observation,
                    'likely_root_cause': a.likely_root_cause, 'recommended_action': a.recommended_action,
                    'urgency': a.urgency, 'operational_impact': a.operational_impact,
                    'reasoning_source': a.reasoning_source,
                }
    return {'available': kpis is not None, 'kpis': kpis}


@router.get('/golden-cycle')
def golden_cycle():
    """The single automatically-selected best-performing historical drum
    cycle (see scripts/dcu/generate-golden-cycle) - this page shows its own
    metadata/filling-phase snapshot directly; the SAME underlying record is
    also what app.dcu.golden_reference now serves, phase-relative, to
    alerting and the /entities/{id}/golden-context overlay above. KPIs here
    are read back as stored at generation time, not recomputed - matches
    app.dcu.kpi_service's own per-cycle values exactly, not a rolling
    average."""
    with connection() as conn, conn.cursor() as cur:
        cur.execute(
            'SELECT cycle_id, selected_at, fresh_feed_throughput_tph, coke_yield_pct, drum_cycle_time_hours, '
            'drum_utilization_pct, furnace_efficiency_pct, coke_off_spec_rate_pct, filling_start_minute, '
            'filling_end_minute, score, score_breakdown FROM dcu_golden_cycle ORDER BY id DESC LIMIT 1'
        )
        row = cur.fetchone()
        if row is None:
            raise HTTPException(
                status_code=404,
                detail='No Golden Cycle has been selected yet - run scripts/dcu/generate-golden-cycle.',
            )
        (cycle_id, selected_at, fresh_feed_throughput_tph, coke_yield_pct, drum_cycle_time_hours,
         drum_utilization_pct, furnace_efficiency_pct, coke_off_spec_rate_pct, filling_start_minute,
         filling_end_minute, score, score_breakdown) = row

        cur.execute(
            'SELECT cycle_id, drum_id, unit_id, cycle_number, phase, status, started_at, completed_at, '
            'target_duration_minutes, elapsed_minutes, fault_label, fresh_feed_processed_tons, coke_produced_tons '
            'FROM dcu_drum_cycles WHERE cycle_id = %s',
            (cycle_id,),
        )
        columns = [desc[0] for desc in cur.description]
        cycle = dict(zip(columns, cur.fetchone()))

        cur.execute(
            'SELECT sulphur_pct, metals_ppm, vcm_pct, moisture_pct, off_spec, measured_at '
            'FROM dcu_lab_results WHERE cycle_id = %s',
            (cycle_id,),
        )
        lab_row = cur.fetchone()
        lab_result = (
            dict(zip(['sulphur_pct', 'metals_ppm', 'vcm_pct', 'moisture_pct', 'off_spec', 'measured_at'], lab_row))
            if lab_row else None
        )

        cur.execute(
            'SELECT elapsed_minutes, {} FROM dcu_telemetry WHERE cycle_id = %s ORDER BY elapsed_minutes'.format(
                ', '.join(config.ALL_PARAMETER_KEYS)
            ),
            (cycle_id,),
        )
        tele_columns = [desc[0] for desc in cur.description]
        merged: dict[int, dict] = {}
        for tele_row in cur.fetchall():
            values = dict(zip(tele_columns, tele_row))
            elapsed = values.pop('elapsed_minutes')
            bucket = merged.setdefault(elapsed, {})
            bucket.update({k: v for k, v in values.items() if v is not None})
        points = [{'elapsed_minutes': elapsed, 'parameters': params} for elapsed, params in sorted(merged.items())]

    return {
        'cycle': cycle,
        'lab_result': lab_result,
        'points': points,
        'kpis': {
            'fresh_feed_throughput_tph': fresh_feed_throughput_tph,
            'coke_yield_pct': coke_yield_pct,
            'drum_cycle_time_hours': drum_cycle_time_hours,
            'drum_utilization_pct': drum_utilization_pct,
            'furnace_efficiency_pct': furnace_efficiency_pct,
            'coke_off_spec_rate_pct': coke_off_spec_rate_pct,
        },
        'filling_window': {'start_minute': filling_start_minute, 'end_minute': filling_end_minute},
        'selected_at': selected_at,
        'score': score,
        'score_breakdown': score_breakdown,
    }


@router.get('/alerts')
def list_alerts(status: str | None = None):
    return [asdict(a) for a in dcu_alert_registry.list_alerts(status)]


@router.get('/alerts/search')
def search_alerts(
    view_status: str | None = None, severity: str | None = None, source: str | None = None,
    unit_id: str | None = None, page: int = 1, page_size: int = 10,
):
    """Server-side-paged + filtered alert search for DcuAlertInbox.tsx's
    table - unlike the bare /alerts above (used by live dashboard polls that
    only ever want a handful of 'Open' alerts), this is what lets the Alert
    Inbox poll every 3s without re-transferring the full alert history (up to
    500 rows of multi-paragraph reasoning text) on every tick."""
    items, total = dcu_alert_registry.list_alerts_page(
        view_status=view_status, severity=severity, source=source, unit_id=unit_id,
        page=max(1, page), page_size=max(1, page_size),
    )
    return {
        'items': [asdict(a) for a in items],
        'total': total,
        'counts': dcu_alert_registry.alert_counts(),
    }


@router.post('/alerts/{alert_id}/acknowledge')
def acknowledge_alert(alert_id: str):
    alert = dcu_alert_registry.acknowledge(alert_id)
    if alert is None:
        raise HTTPException(status_code=404, detail=f"'{alert_id}' is not a known DCU alert")
    return asdict(alert)


@router.post('/alerts/{alert_id}/reject')
def reject_alert(alert_id: str):
    alert = dcu_alert_registry.reject(alert_id)
    if alert is None:
        raise HTTPException(status_code=404, detail=f"'{alert_id}' is not a known DCU alert")
    return asdict(alert)
