"""The DCU AI Copilot's ONLY window onto the rest of the DCU subsystem -
every copilot tool function (see app.dcu.copilot.tools) calls something in
this module, never app.dcu.registry/alert_service/kpi_service directly. Each
function here wraps an already-existing call and returns a plain dict shaped
for prompting - never a DcuAlert/DcuDrumCycle/Postgres-row object.

Mirrors app.copilot.data_access's role exactly, scoped to DCU's own state -
no shared code, no shared table, no import from the Pharma copilot package.
"""
from app.db import connection
from app.dcu import config, kpi_prediction, ml, parameter_prediction, registry
from app.dcu.alert_service import dcu_alert_registry
from app.dcu.registry import dcu_registry

RECENT_TELEMETRY_DEFAULT_MINUTES = 10

_SEVERITY_RANK = {'Critical': 1, 'Warning': 0}
_KPI_STATUS_RANK = {'critical': 2, 'warning': 1, 'normal': 0}

# How many of a drum's open alerts to surface in the fleet overview - same
# reasoning as Pharma's FLEET_OVERVIEW_TOP_ALERTS (enough to see the leading
# issue(s) without ballooning token cost across every drum at once).
FLEET_OVERVIEW_TOP_ALERTS = 2


def _format_alert(a) -> dict:
    return {
        'alert_id': a.alert_id,
        'entity_id': a.entity_id,
        'parameter': a.parameter,
        'source': a.source,
        'severity': a.severity,
        'trigger_type': a.trigger_type,
        'observation': a.observation,
        'predicted_observation': a.predicted_observation,
        'likely_root_cause': a.likely_root_cause,
        'recommended_action': a.recommended_action,
        'urgency': a.urgency,
        'operational_impact': a.operational_impact,
        'human_decision': a.human_decision,
    }


def _condense_kpi_prediction(kpi_prediction_result: dict | None) -> dict | None:
    """Trims the full KPI Prediction result down to status-only per target
    for the fleet overview - same reasoning as Pharma's own condensing
    function (cheap to scan across every drum; use get_latest_kpi_prediction
    for the full detail on one drum)."""
    if kpi_prediction_result is None:
        return None
    statuses = []
    for key in ('coke_yield_pct', 'drum_utilization_pct', 'furnace_efficiency_pct', 'sulphur_pct', 'vcm_pct'):
        v = kpi_prediction_result.get(key)
        if v is not None:
            statuses.append({'key': key, 'predicted': v['predicted'], 'confidence': v['confidence']})
    quality = kpi_prediction_result.get('quality')
    off_spec_risk = bool(quality and quality['off_spec_predicted'])
    return {'off_spec_risk_predicted': off_spec_risk, 'kpis': statuses}


def _golden_cycle_kpis() -> dict | None:
    with connection() as conn, conn.cursor() as cur:
        cur.execute(
            'SELECT cycle_id, fresh_feed_throughput_tph, coke_yield_pct, drum_cycle_time_hours, '
            'drum_utilization_pct, furnace_efficiency_pct, coke_off_spec_rate_pct '
            'FROM dcu_golden_cycle ORDER BY id DESC LIMIT 1'
        )
        row = cur.fetchone()
    if row is None:
        return None
    return {
        'golden_cycle_id': row[0], 'fresh_feed_throughput_tph': row[1], 'coke_yield_pct': row[2],
        'drum_cycle_time_hours': row[3], 'drum_utilization_pct': row[4],
        'furnace_efficiency_pct': row[5], 'coke_off_spec_rate_pct': row[6],
    }


def get_fleet_overview(unit_id: str | None = None) -> list[dict]:
    """One compact call covering every drum's essential status, a condensed
    KPI-prediction status, and its top open alerts - the entry point for any
    broad/multi-drum question ("what's running", "which drum needs
    attention", "any critical faults"). Fetches open alerts ONCE for the
    whole fleet, not once per drum. Excludes raw telemetry and full KPI/
    alert detail to stay cheap regardless of fleet size - use the per-drum
    tools below for that."""
    entities = dcu_registry.list_entities(unit_id)
    drums = [e for e in entities if e['kind'] == 'drum']

    alerts_by_entity: dict[str, list] = {}
    for a in dcu_alert_registry.list_alerts('Open'):
        alerts_by_entity.setdefault(a.entity_id, []).append(a)

    overview = []
    for d in drums:
        drum_id = d['entity_id']
        unit = registry.unit_of(drum_id)
        related_alerts = (
            alerts_by_entity.get(drum_id, [])
            + alerts_by_entity.get(registry.furnace_id(unit), [])
            + alerts_by_entity.get(registry.fractionator_id(unit), [])
        )
        related_alerts.sort(key=lambda a: _SEVERITY_RANK.get(a.severity, -1), reverse=True)
        overview.append({
            'drum_id': drum_id, 'unit_id': unit, 'phase': d['phase'], 'status': d['status'],
            'elapsed_minutes': d['elapsed_minutes'], 'target_duration_minutes': d['target_duration_minutes'],
            'cycle_number': d.get('cycle_number'), 'fault_label': d.get('fault_label'),
            'kpi_status': _condense_kpi_prediction(kpi_prediction.predict_final_kpis(drum_id)),
            'open_alert_count': len(related_alerts),
            'top_alerts': [_format_alert(a) for a in related_alerts[:FLEET_OVERVIEW_TOP_ALERTS]],
        })
    return overview


def get_drum_status(drum_id: str) -> dict | None:
    cycle = dcu_registry.get_cycle(drum_id)
    if cycle is None:
        return None
    return {
        'drum_id': drum_id, 'unit_id': registry.unit_of(drum_id), 'phase': cycle.phase, 'status': cycle.status,
        'cycle_number': cycle.cycle_number, 'elapsed_minutes': cycle.elapsed_minutes,
        'target_duration_minutes': cycle.target_duration_minutes, 'fault_label': cycle.fault_label,
    }


def get_latest_kpi_prediction(drum_id: str) -> dict | None:
    """The KPI Prediction model's full forecast for this drum's current
    cycle (Coke Yield, Drum Cycle Time, Drum Utilization, Furnace Efficiency,
    Sulphur%/VCM% and derived Coke Quality), each with a confidence level.
    None if the drum isn't known or there isn't 30+ minutes of history yet."""
    return kpi_prediction.predict_final_kpis(drum_id)


def get_latest_parameter_prediction(drum_id: str) -> dict | None:
    """The Parameter Prediction model's 30-min-ahead forecast for all 12
    process parameters this drum's unit exposes (its own 4 + its furnace's 7
    + its fractionator's 1), with human-readable labels/units. None if there
    isn't enough live history yet."""
    predicted = parameter_prediction.predict_from_drum_context(drum_id)
    if predicted is None:
        return None
    return [
        {'key': key, 'label': config.PARAMETER_LABELS[key], 'unit': config.PARAMETER_UNITS[key], 'predicted_in_30min': value}
        for key, value in predicted.items()
    ]


def get_ml_fault_prediction(drum_id: str) -> dict | None:
    """The fault RandomForestClassifier's current read for this drum -
    which of the 6 fault classes (including 'Normal') it thinks is most
    likely right now, with the model's own class probabilities."""
    return ml.predict(drum_id)


def get_active_alerts(drum_id: str) -> list[dict]:
    """Open alerts for this drum AND its unit's furnace/fractionator (a
    furnace-owned parameter deviation is relevant evidence for the drum it's
    currently feeding) - full detail. For a fleet-wide question, use
    get_fleet_overview instead (it already includes each drum's top alerts)."""
    unit = registry.unit_of(drum_id)
    relevant_entities = {drum_id, registry.furnace_id(unit), registry.fractionator_id(unit)}
    alerts = dcu_alert_registry.list_alerts('Open')
    matching = [a for a in alerts if a.entity_id in relevant_entities]
    return [_format_alert(a) for a in matching]


def get_recent_telemetry(entity_id: str, minutes: int = RECENT_TELEMETRY_DEFAULT_MINUTES) -> list[dict]:
    """Trailing window of raw sensor readings for one entity (a drum, or its
    unit's furnace/fractionator) - only call when the user explicitly asks
    about raw values/trends, not for a general status question."""
    history = dcu_registry.get_recent_telemetry(entity_id)
    recent = history[-minutes:] if history and minutes > 0 else []
    return [
        {'elapsed_minutes': r.elapsed_minutes, **{k: getattr(r, k) for k in config.ALL_PARAMETER_KEYS if getattr(r, k) is not None}}
        for r in recent
    ]


def get_golden_cycle_kpis() -> dict | None:
    """The automatically-selected best-performing historical drum cycle's
    own KPIs - the reference point for "how does this compare to a normal/
    ideal cycle" questions. None if no Golden Cycle has been selected yet."""
    return _golden_cycle_kpis()


def _with_derived_outcome(cycle: dict) -> dict:
    feed, coke = cycle.get('fresh_feed_processed_tons'), cycle.get('coke_produced_tons')
    cycle['coke_yield_pct'] = round(coke / feed * 100, 2) if feed and coke is not None else None
    started, completed = cycle.get('started_at'), cycle.get('completed_at')
    cycle['cycle_duration_hours'] = round((completed - started).total_seconds() / 3600, 2) if started and completed else None
    return cycle


def get_recent_completed_cycles(drum_id: str | None = None, unit_id: str | None = None, limit: int = 5) -> list[dict]:
    """The most recent COMPLETED drum cycles (newest first), same table as
    the human-facing Drum Cycle Explorer - gives the Copilot something
    concrete to compare the current/last cycle against for "was the last
    cycle slower/lower-yield than usual" style questions. The model compares
    these real numbers itself; this never pre-computes a verdict."""
    conditions = ["status = 'Completed'"]
    params: list = []
    if drum_id:
        conditions.append('drum_id = %s')
        params.append(drum_id)
    if unit_id:
        conditions.append('unit_id = %s')
        params.append(unit_id)
    query = (
        'SELECT cycle_id, drum_id, unit_id, cycle_number, started_at, completed_at, '
        'target_duration_minutes, fault_label, fresh_feed_processed_tons, coke_produced_tons '
        f"FROM dcu_drum_cycles WHERE {' AND '.join(conditions)} ORDER BY completed_at DESC LIMIT %s"
    )
    params.append(limit)
    with connection() as conn, conn.cursor() as cur:
        cur.execute(query, params)
        columns = [desc[0] for desc in cur.description]
        rows = cur.fetchall()
    return [_with_derived_outcome(dict(zip(columns, row))) for row in rows]


def get_cycle_detail(cycle_id: str) -> dict | None:
    """Full detail for ONE specific historical cycle, identified by a prior
    get_recent_completed_cycles call: its own outcome, lab result, and -
    crucially - any alerts ACTUALLY raised on its drum/furnace/fractionator
    during its real time window (not a guess). An empty alerts_recorded list
    is a genuine, honest answer for a cycle generated in bulk by
    generate_dcu_golden_cycle.py rather than ticked live - say so plainly,
    never invent a cause when none was logged."""
    with connection() as conn, conn.cursor() as cur:
        cur.execute(
            'SELECT cycle_id, drum_id, unit_id, cycle_number, started_at, completed_at, '
            'target_duration_minutes, fault_label, fresh_feed_processed_tons, coke_produced_tons '
            'FROM dcu_drum_cycles WHERE cycle_id = %s',
            (cycle_id,),
        )
        columns = [desc[0] for desc in cur.description]
        row = cur.fetchone()
        if row is None:
            return None
        cycle = _with_derived_outcome(dict(zip(columns, row)))

        cur.execute(
            'SELECT sulphur_pct, metals_ppm, vcm_pct, moisture_pct, off_spec FROM dcu_lab_results WHERE cycle_id = %s',
            (cycle_id,),
        )
        lab_row = cur.fetchone()
        lab_result = (
            dict(zip(['sulphur_pct', 'metals_ppm', 'vcm_pct', 'moisture_pct', 'off_spec'], lab_row))
            if lab_row else None
        )

    alerts_recorded: list[dict] = []
    started, completed, unit = cycle.get('started_at'), cycle.get('completed_at'), cycle.get('unit_id')
    if started and completed:
        entities = [cycle['drum_id']]
        if unit:
            entities += [registry.furnace_id(unit), registry.fractionator_id(unit)]
        for entity_id in entities:
            alerts_recorded += [
                _format_alert(a) for a in dcu_alert_registry.list_alerts_for_entity_between(entity_id, started, completed)
            ]

    return {'cycle': cycle, 'lab_result': lab_result, 'alerts_recorded': alerts_recorded}
