"""DCU alert generation - deterministic threshold-band checks on the 12
process parameters (now also checking the Parameter Prediction model's 30-
min-ahead forecast against the same band - trigger_type reflects whether the
CURRENT reading, the PREDICTED one, or BOTH are off), the ML fault
classifier's predicted class, and the KPI Prediction model's forecasted
final-cycle outcome, as three independent alert sources. Writes to
dcu_alerts (its own table - see schema_dcu_alerts.sql +
schema_dcu_prediction_alerts.sql) via DcuAlertRegistry below.

Independent of app.live.alert_registry - no shared code, no shared table.
likely_root_cause/recommended_action/urgency/operational_impact now come
from app.dcu.dcu_llm_agent (Static template by default, real Azure OpenAI
reasoning in Agent LLM mode - see app.dcu.ai_mode) instead of a fixed inline
template - see each sync_* method's own comment for exactly when reasoning
is (re)generated vs reused from the existing open alert.
"""
import logging
import threading
from datetime import datetime, timezone

from app.db import connection
from app.dcu import config, dcu_llm_agent, golden_reference, kpi_prediction, ml, parameter_prediction
from app.dcu import registry
from app.dcu.models import DcuAlert
from app.dcu.registry import dcu_registry

logger = logging.getLogger(__name__)

WARNING_MARGIN_FRACTION = 0.5
ML_CONFIDENCE_THRESHOLD = 0.5  # minimum top-class probability before the ML prediction becomes an alert

SEVERITY_RANK = {'Normal': 0, 'Warning': 1, 'Critical': 2}

# KPI Prediction alerting: a SHORTFALL below the Golden Cycle's own stored
# value - all 3 numeric targets here are higher-is-better, so a predicted
# value ABOVE golden is never alertable, only below. Same 5%/15% thresholds
# Pharma's own kpi_prediction_agent uses (WARNING_THRESHOLD_PCT/
# CRITICAL_THRESHOLD_PCT). Drum Cycle Time is deliberately excluded - unlike
# the other 3, there's no clear "bad direction" for it in this simulator.
KPI_PREDICTION_WARNING_THRESHOLD_PCT = 5.0
KPI_PREDICTION_CRITICAL_THRESHOLD_PCT = 15.0
KPI_PREDICTION_LABELS = {
    'coke_yield_pct': 'Coke Yield', 'drum_utilization_pct': 'Drum Utilization',
    'furnace_efficiency_pct': 'Furnace Efficiency', 'quality': 'Coke Quality',
}

ALERT_COLUMNS = [
    'alert_id', 'entity_id', 'parameter', 'source', 'trigger_type', 'severity',
    'detected_at_elapsed_minutes', 'created_at', 'observation', 'predicted_observation',
    'time_to_breach_minutes', 'confidence', 'likely_root_cause', 'recommended_action',
    'status', 'resolved_at_elapsed_minutes', 'resolved_at', 'human_decision', 'human_decision_at', 'decided_by',
    'urgency', 'operational_impact', 'reasoning_source', 'unit_id',
]


def classify(value: float, baseline: float, band_half_width: float) -> str:
    """Deterministic threshold-band check - same shape as app.live's
    classify_actual, independent code. `baseline` must be the Golden Cycle's
    own recorded reading at the equivalent phase-relative point
    (app.dcu.golden_reference), not the live simulator's own baseline, which
    already bakes in any active fault."""
    lower, upper = baseline - band_half_width, baseline + band_half_width
    if value < lower or value > upper:
        return 'Critical'
    margin = band_half_width * WARNING_MARGIN_FRACTION
    if value < lower + margin or value > upper - margin:
        return 'Warning'
    return 'Normal'


def _golden_cycle_kpis() -> dict[str, float] | None:
    """The stored Golden Cycle's own KPIs (see app.dcu's golden-cycle
    feature) - the comparison target for KPI Prediction alerts. None if no
    Golden Cycle has been selected yet (the generator script hasn't run)."""
    with connection() as conn, conn.cursor() as cur:
        cur.execute(
            'SELECT coke_yield_pct, drum_utilization_pct, furnace_efficiency_pct '
            'FROM dcu_golden_cycle ORDER BY id DESC LIMIT 1'
        )
        row = cur.fetchone()
    if row is None:
        return None
    return {'coke_yield_pct': row[0], 'drum_utilization_pct': row[1], 'furnace_efficiency_pct': row[2]}


def _classify_kpi_shortfall(predicted: float, golden: float) -> str:
    if not golden:
        return 'Normal'
    shortfall_pct = (golden - predicted) / abs(golden) * 100.0
    if shortfall_pct >= KPI_PREDICTION_CRITICAL_THRESHOLD_PCT:
        return 'Critical'
    if shortfall_pct >= KPI_PREDICTION_WARNING_THRESHOLD_PCT:
        return 'Warning'
    return 'Normal'


def _row_to_alert(row: tuple) -> DcuAlert:
    return DcuAlert(**dict(zip(ALERT_COLUMNS, row)))


class DcuAlertRegistry:
    def __init__(self):
        self._seq = 0
        self._seq_initialized = False
        self._seq_lock = threading.Lock()

    def _next_id(self) -> str:
        with self._seq_lock:
            if not self._seq_initialized:
                with connection() as conn, conn.cursor() as cur:
                    cur.execute('SELECT alert_id FROM dcu_alerts')
                    rows = cur.fetchall()
                self._seq = max((int(r[0].split('-')[-1]) for r in rows), default=0)
                self._seq_initialized = True
            self._seq += 1
            return f'DCU-ALERT-{self._seq:04d}'

    def _find_open(self, entity_id: str, parameter: str) -> DcuAlert | None:
        with connection() as conn, conn.cursor() as cur:
            cur.execute(
                f"SELECT {', '.join(ALERT_COLUMNS)} FROM dcu_alerts WHERE entity_id=%s AND parameter=%s AND status='Open'",
                (entity_id, parameter),
            )
            row = cur.fetchone()
        return _row_to_alert(row) if row else None

    def _find_open_ml_alert(self, entity_id: str) -> DcuAlert | None:
        with connection() as conn, conn.cursor() as cur:
            cur.execute(
                f"SELECT {', '.join(ALERT_COLUMNS)} FROM dcu_alerts WHERE entity_id=%s AND source='dcu_ml_classifier' AND status='Open'",
                (entity_id,),
            )
            row = cur.fetchone()
        return _row_to_alert(row) if row else None

    def sync_parameter(
        self, entity_id: str, drum_id: str, parameter: str, value: float, predicted_value: float | None,
        baseline: float, elapsed_minutes: int, classifier_reading: dict | None = None,
    ) -> None:
        """Checks the CURRENT reading and, if available, the Parameter
        Prediction model's 30-min-ahead forecast - both against the same
        band (predicted_value is compared against TODAY's golden baseline,
        not one shifted 30 minutes ahead - a deliberate simplification that
        avoids touching registry.py's golden-context logic; accurate almost
        everywhere in a cycle, slightly optimistic/pessimistic right at a
        phase transition). trigger_type reflects which one(s) are actually
        off - 'current', 'predicted', or 'both' - same single alert row per
        (entity_id, parameter) as before, never a second row per trigger
        type.

        likely_root_cause/recommended_action/urgency/operational_impact are
        (re)generated via app.dcu.dcu_llm_agent only when severity or
        trigger_type actually CHANGE from the existing open alert (or on
        first creation) - not on every tick - so an unchanged alert keeps its
        existing reasoning text (and never re-calls Azure OpenAI in Agent LLM
        mode just because the same deviation is still ongoing)."""
        band_half_width = config.PARAMETER_ALERT_BAND[parameter]
        current_severity = classify(value, baseline, band_half_width)
        predicted_severity = classify(predicted_value, baseline, band_half_width) if predicted_value is not None else 'Normal'
        existing = self._find_open(entity_id, parameter)

        if current_severity == 'Normal' and predicted_severity == 'Normal':
            if existing is not None:
                self._resolve(existing.alert_id, elapsed_minutes)
            return

        if current_severity != 'Normal' and predicted_severity != 'Normal':
            trigger_type = 'both'
            severity = current_severity if SEVERITY_RANK[current_severity] >= SEVERITY_RANK[predicted_severity] else predicted_severity
        elif current_severity != 'Normal':
            trigger_type, severity = 'current', current_severity
        else:
            trigger_type, severity = 'predicted', predicted_severity

        label = config.PARAMETER_LABELS[parameter]
        unit = config.PARAMETER_UNITS[parameter]
        observation = (
            f'{label} is {value:.2f}{unit}, outside the expected {baseline:.2f}{unit} '
            f'+/-{band_half_width:.2f}{unit} band ({current_severity}).'
            if current_severity != 'Normal' else
            f'{label} is currently {value:.2f}{unit}, within the expected band.'
        )
        predicted_observation = None
        if predicted_value is not None:
            predicted_observation = (
                f'{label} is forecast to be {predicted_value:.2f}{unit} in 30 minutes, '
                + (f'outside the expected {baseline:.2f}{unit} +/-{band_half_width:.2f}{unit} band ({predicted_severity}).'
                   if predicted_severity != 'Normal' else 'within the expected band.')
            )

        needs_reasoning = existing is None or existing.severity != severity or existing.trigger_type != trigger_type
        if needs_reasoning:
            reasoning = dcu_llm_agent.generate_parameter_alert_reasoning({
                'entity_id': entity_id, 'drum_id': drum_id, 'parameter_label': label, 'unit': unit,
                'trigger_type': trigger_type, 'severity': severity,
                'current': {'value': value, 'golden': baseline, 'status': current_severity} if current_severity != 'Normal' else None,
                'predicted': (
                    {'value': predicted_value, 'golden': baseline, 'status': predicted_severity}
                    if predicted_value is not None and predicted_severity != 'Normal' else None
                ),
                'classifier_reading': classifier_reading,
            })
        else:
            reasoning = {
                'likely_root_cause': existing.likely_root_cause, 'recommended_action': existing.recommended_action,
                'urgency': existing.urgency, 'operational_impact': existing.operational_impact,
                'reasoning_source': existing.reasoning_source,
            }

        if existing is not None:
            self._update(
                existing.alert_id, severity=severity, trigger_type=trigger_type, observation=observation,
                predicted_observation=predicted_observation, detected_at_elapsed_minutes=elapsed_minutes,
                likely_root_cause=reasoning['likely_root_cause'], recommended_action=reasoning['recommended_action'],
                urgency=reasoning['urgency'], operational_impact=reasoning['operational_impact'],
                reasoning_source=reasoning['reasoning_source'],
            )
        else:
            alert = DcuAlert(
                alert_id=self._next_id(), entity_id=entity_id, parameter=parameter, source='dcu_parameter',
                trigger_type=trigger_type, severity=severity, detected_at_elapsed_minutes=elapsed_minutes,
                created_at=datetime.now(timezone.utc), observation=observation, predicted_observation=predicted_observation,
                time_to_breach_minutes=None, confidence='Medium',
                likely_root_cause=reasoning['likely_root_cause'], recommended_action=reasoning['recommended_action'],
                status='Open', urgency=reasoning['urgency'], operational_impact=reasoning['operational_impact'],
                reasoning_source=reasoning['reasoning_source'], unit_id=registry.unit_of(entity_id),
            )
            self._insert(alert)

    def sync_ml_prediction(self, drum_id: str, prediction: dict, elapsed_minutes: int) -> None:
        predicted_class = prediction['predicted_class']
        top_probability = prediction['class_probabilities'].get(predicted_class, 0.0)
        open_ml_alert = self._find_open_ml_alert(drum_id)

        if predicted_class == 'Normal' or top_probability < ML_CONFIDENCE_THRESHOLD:
            if open_ml_alert is not None:
                self._resolve(open_ml_alert.alert_id, elapsed_minutes)
            return

        if open_ml_alert is not None and open_ml_alert.parameter == predicted_class:
            observation = (
                f'ML fault classifier predicts "{predicted_class}" for {drum_id} with {top_probability:.0%} confidence. '
                'Based on a classifier trained entirely on simulated data - not a confirmed diagnosis.'
            )
            self._update(open_ml_alert.alert_id, severity='Warning', observation=observation, detected_at_elapsed_minutes=elapsed_minutes)
            return
        if open_ml_alert is not None:
            # Top prediction changed to a different class - resolve the old
            # one and open a fresh alert rather than relabeling in place.
            self._resolve(open_ml_alert.alert_id, elapsed_minutes)

        observation = (
            f'ML fault classifier predicts "{predicted_class}" for {drum_id} with {top_probability:.0%} confidence. '
            'Based on a classifier trained entirely on simulated data - not a confirmed diagnosis.'
        )
        alert = DcuAlert(
            alert_id=self._next_id(), entity_id=drum_id, parameter=predicted_class, source='dcu_ml_classifier',
            trigger_type='current', severity='Warning', detected_at_elapsed_minutes=elapsed_minutes,
            created_at=datetime.now(timezone.utc), observation=observation, predicted_observation=None,
            time_to_breach_minutes=None, confidence='Medium' if top_probability < 0.8 else 'High',
            likely_root_cause=f'ML classifier flagged "{predicted_class}" as the most likely current condition.',
            recommended_action='Review the Drum Cycle Explorer for this drum and compare against the Golden Cycle.',
            status='Open', unit_id=registry.unit_of(drum_id),
        )
        self._insert(alert)

    def sync_kpi_prediction(
        self, drum_id: str, kpi_prediction_result: dict, elapsed_minutes: int, classifier_reading: dict | None = None,
    ) -> None:
        """One alert per abnormal predicted final-cycle KPI - source
        'dcu_kpi_prediction', trigger_type always 'predicted' (it's
        inherently a forecast of an outcome that hasn't happened yet).
        Compared against the stored Golden Cycle's own KPIs (reusing that
        existing data, not a new reference). Reasoning is (re)generated via
        app.dcu.dcu_llm_agent only when severity actually changes (or on
        first creation) - same reuse-if-unchanged rule as sync_parameter."""
        golden = _golden_cycle_kpis()
        checks: list[tuple[str, str, float | None, float | None, str]] = []
        if golden is not None:
            for key in ('coke_yield_pct', 'drum_utilization_pct', 'furnace_efficiency_pct'):
                predicted = kpi_prediction_result[key]['predicted']
                confidence = kpi_prediction_result[key]['confidence']
                checks.append((key, _classify_kpi_shortfall(predicted, golden[key]), predicted, golden[key], confidence))

        quality = kpi_prediction_result['quality']
        checks.append(('quality', 'Critical' if quality['off_spec_predicted'] else 'Normal', None, None, quality['confidence']))

        abnormal_labels = {key: KPI_PREDICTION_LABELS[key] for key, severity, *_ in checks if severity != 'Normal'}

        for key, severity, predicted, golden_value, confidence in checks:
            existing = self._find_open(drum_id, key)
            if severity == 'Normal':
                if existing is not None:
                    self._resolve(existing.alert_id, elapsed_minutes)
                continue

            label = KPI_PREDICTION_LABELS[key]
            if key == 'quality':
                observation = (
                    f"Predicted coke quality for {drum_id}'s current cycle is Off-Spec Risk "
                    f"(Sulphur/VCM margin forecast at {quality['quality_margin_pct']:.1f}% below the off-spec limit)."
                )
            else:
                observation = (
                    f"Predicted final {label} for {drum_id}'s current cycle is {predicted:.1f}%, "
                    f"below the Golden Cycle's {golden_value:.1f}% ({severity})."
                )

            needs_reasoning = existing is None or existing.severity != severity
            if needs_reasoning:
                co_flagged = [v for k, v in abnormal_labels.items() if k != key]
                reasoning = dcu_llm_agent.generate_kpi_alert_reasoning({
                    'drum_id': drum_id, 'kpi_label': label, 'severity': severity,
                    'predicted': predicted, 'golden': golden_value,
                    'classifier_reading': classifier_reading, 'co_flagged_kpis': co_flagged,
                })
            else:
                reasoning = {
                    'likely_root_cause': existing.likely_root_cause, 'recommended_action': existing.recommended_action,
                    'urgency': existing.urgency, 'operational_impact': existing.operational_impact,
                    'reasoning_source': existing.reasoning_source,
                }

            if existing is not None:
                self._update(
                    existing.alert_id, severity=severity, observation=observation, detected_at_elapsed_minutes=elapsed_minutes,
                    likely_root_cause=reasoning['likely_root_cause'], recommended_action=reasoning['recommended_action'],
                    urgency=reasoning['urgency'], operational_impact=reasoning['operational_impact'],
                    reasoning_source=reasoning['reasoning_source'],
                )
            else:
                alert = DcuAlert(
                    alert_id=self._next_id(), entity_id=drum_id, parameter=key, source='dcu_kpi_prediction',
                    trigger_type='predicted', severity=severity, detected_at_elapsed_minutes=elapsed_minutes,
                    created_at=datetime.now(timezone.utc), observation=observation, predicted_observation=None,
                    time_to_breach_minutes=None, confidence=confidence,
                    likely_root_cause=reasoning['likely_root_cause'], recommended_action=reasoning['recommended_action'],
                    status='Open', urgency=reasoning['urgency'], operational_impact=reasoning['operational_impact'],
                    reasoning_source=reasoning['reasoning_source'], unit_id=registry.unit_of(drum_id),
                )
                self._insert(alert)

    def _insert(self, alert: DcuAlert) -> None:
        values = tuple(getattr(alert, col) for col in ALERT_COLUMNS)
        placeholders = ', '.join(['%s'] * len(ALERT_COLUMNS))
        with connection() as conn, conn.cursor() as cur:
            cur.execute(
                f"INSERT INTO dcu_alerts ({', '.join(ALERT_COLUMNS)}) VALUES ({placeholders}) ON CONFLICT DO NOTHING",
                values,
            )
            conn.commit()

    def _update(self, alert_id: str, **fields) -> None:
        set_clause = ', '.join(f'{k}=%s' for k in fields)
        with connection() as conn, conn.cursor() as cur:
            cur.execute(f'UPDATE dcu_alerts SET {set_clause} WHERE alert_id=%s', (*fields.values(), alert_id))
            conn.commit()

    def _resolve(self, alert_id: str, elapsed_minutes: int) -> None:
        self._update(
            alert_id, status='Resolved', resolved_at_elapsed_minutes=elapsed_minutes, resolved_at=datetime.now(timezone.utc),
        )

    def list_alerts(self, status: str | None = None) -> list[DcuAlert]:
        query = f"SELECT {', '.join(ALERT_COLUMNS)} FROM dcu_alerts"
        params: tuple = ()
        if status:
            query += ' WHERE status=%s'
            params = (status,)
        query += ' ORDER BY created_at DESC LIMIT 500'
        with connection() as conn, conn.cursor() as cur:
            cur.execute(query, params)
            rows = cur.fetchall()
        return [_row_to_alert(row) for row in rows]

    def list_alerts_for_entity_between(self, entity_id: str, since: datetime, until: datetime) -> list[DcuAlert]:
        """ALL alerts (any status) ever raised against one entity whose
        created_at falls within [since, until] - used by the Copilot's
        get_cycle_detail tool to ground a historical cycle's 'why' in
        whatever was ACTUALLY logged for it at the time, never a guess.
        Historical cycles bulk-generated by generate_dcu_golden_cycle.py were
        never ticked live, so this will correctly return an empty list for
        those - not a bug, there's genuinely nothing to report."""
        with connection() as conn, conn.cursor() as cur:
            cur.execute(
                f"SELECT {', '.join(ALERT_COLUMNS)} FROM dcu_alerts "
                'WHERE entity_id=%s AND created_at BETWEEN %s AND %s ORDER BY created_at ASC',
                (entity_id, since, until),
            )
            rows = cur.fetchall()
        return [_row_to_alert(row) for row in rows]

    # 'view status' is a UI-level concept (New/Acknowledged/Rejected/Resolved)
    # derived from TWO columns, not stored directly - same precedence as the
    # frontend's viewStatus() helper (DcuAlertInbox.tsx): human_decision wins
    # over status, 'Resolved' only applies when no human decision was made.
    _VIEW_STATUS_CASE_SQL = (
        "CASE "
        "WHEN human_decision = 'Acknowledged' THEN 'Acknowledged' "
        "WHEN human_decision = 'Rejected' THEN 'Rejected' "
        "WHEN human_decision IS NULL AND status = 'Resolved' THEN 'Resolved' "
        "ELSE 'New' END"
    )

    def list_alerts_page(
        self, view_status: str | None = None, severity: str | None = None, source: str | None = None,
        unit_id: str | None = None, page: int = 1, page_size: int = 10,
    ) -> tuple[list[DcuAlert], int]:
        """Server-side-filtered + paged alert search for the Alert Inbox
        table - unlike list_alerts/list_alerts(status=...) (used by the live
        dashboard polls, which only ever ask for a handful of 'Open' alerts),
        this is what lets the Inbox poll every 3s without re-transferring the
        full (up to 500-row, full-reasoning-text) alert history every tick."""
        conditions: list[str] = []
        params: list = []
        if view_status:
            conditions.append(f'({self._VIEW_STATUS_CASE_SQL}) = %s')
            params.append(view_status)
        if severity:
            conditions.append('severity = %s')
            params.append(severity)
        if source:
            conditions.append('source = %s')
            params.append(source)
        if unit_id:
            conditions.append('unit_id = %s')
            params.append(unit_id)
        where = f" WHERE {' AND '.join(conditions)}" if conditions else ''
        with connection() as conn, conn.cursor() as cur:
            cur.execute(f'SELECT count(*) FROM dcu_alerts{where}', params)
            total = cur.fetchone()[0]
            cur.execute(
                f"SELECT {', '.join(ALERT_COLUMNS)} FROM dcu_alerts{where} ORDER BY created_at DESC LIMIT %s OFFSET %s",
                (*params, page_size, (page - 1) * page_size),
            )
            rows = cur.fetchall()
        return [_row_to_alert(row) for row in rows], total

    def alert_counts(self) -> dict:
        """Counts for the 5 KPI filter cards - always over the FULL table,
        independent of whatever page/filters are currently selected (matches
        the frontend's prior behavior of computing these off the complete,
        unfiltered alert list)."""
        with connection() as conn, conn.cursor() as cur:
            cur.execute(f"""
                SELECT
                  count(*) FILTER (WHERE ({self._VIEW_STATUS_CASE_SQL}) = 'New') AS new,
                  count(*) FILTER (WHERE ({self._VIEW_STATUS_CASE_SQL}) = 'Acknowledged') AS acknowledged,
                  count(*) FILTER (WHERE ({self._VIEW_STATUS_CASE_SQL}) = 'Rejected') AS rejected,
                  count(*) FILTER (WHERE ({self._VIEW_STATUS_CASE_SQL}) = 'Resolved') AS resolved,
                  count(*) FILTER (WHERE severity = 'Critical' AND ({self._VIEW_STATUS_CASE_SQL}) = 'New') AS critical_open
                FROM dcu_alerts
            """)
            new, acknowledged, rejected, resolved, critical_open = cur.fetchone()
            cur.execute(f"""
                SELECT created_at FROM dcu_alerts
                WHERE severity = 'Critical' AND ({self._VIEW_STATUS_CASE_SQL}) = 'New'
                ORDER BY created_at ASC LIMIT 1
            """)
            oldest_row = cur.fetchone()
            cur.execute('SELECT DISTINCT source FROM dcu_alerts ORDER BY source')
            sources = [r[0] for r in cur.fetchall()]
            cur.execute('SELECT DISTINCT unit_id FROM dcu_alerts WHERE unit_id IS NOT NULL ORDER BY unit_id')
            units = [r[0] for r in cur.fetchall()]
        return {
            'new': new, 'acknowledged': acknowledged, 'rejected': rejected, 'resolved': resolved,
            'critical_open': critical_open,
            'oldest_critical_open_created_at': oldest_row[0] if oldest_row else None,
            'sources': sources, 'units': units,
        }

    def get(self, alert_id: str) -> DcuAlert | None:
        with connection() as conn, conn.cursor() as cur:
            cur.execute(f"SELECT {', '.join(ALERT_COLUMNS)} FROM dcu_alerts WHERE alert_id=%s", (alert_id,))
            row = cur.fetchone()
        return _row_to_alert(row) if row else None

    def acknowledge(self, alert_id: str, decided_by: str | None = None) -> DcuAlert | None:
        self._update(alert_id, human_decision='Acknowledged', human_decision_at=datetime.now(timezone.utc), decided_by=decided_by)
        return self.get(alert_id)

    def reject(self, alert_id: str, decided_by: str | None = None) -> DcuAlert | None:
        self._update(alert_id, human_decision='Rejected', human_decision_at=datetime.now(timezone.utc), decided_by=decided_by)
        return self.get(alert_id)


dcu_alert_registry = DcuAlertRegistry()


def check_entity(drum_id: str) -> None:
    """Runs the deterministic parameter-band check (current + Parameter
    Prediction's 30-min-ahead forecast, over all 12 combined-context
    parameters), the ML fault classifier check, and the KPI Prediction
    check - three independent alert sources for one drum, called once per
    tick per drum by app.dcu.scheduler. No scheduler.py change needed - this
    is already the single per-tick entry point it calls.

    The fault classifier's prediction is computed once (same single call as
    before, just moved earlier) and its result is reused twice: once for its
    own sync_ml_prediction alert (unchanged), and again as root-cause
    evidence handed to the parameter/KPI reasoning layer (app.dcu.
    dcu_llm_agent) - not a second model call."""
    context = dcu_registry.get_combined_context(drum_id)
    cycle = dcu_registry.get_cycle(drum_id)
    if not context or cycle is None:
        return

    current_boundaries = dcu_registry.get_phase_boundaries(drum_id)
    golden = golden_reference.get_reference_reading(current_boundaries, cycle.elapsed_minutes) if current_boundaries else None
    if not golden:
        return

    prediction = ml.predict_and_record(drum_id)
    classifier_reading = (
        {
            'predicted_class': prediction['predicted_class'],
            'top_probability': prediction['class_probabilities'].get(prediction['predicted_class'], 0.0),
        }
        if prediction is not None else None
    )

    predicted_params = parameter_prediction.predict_from_drum_context(drum_id)

    unit_id = registry.unit_of(drum_id)
    for parameter in config.ALL_PARAMETER_KEYS:
        if parameter not in context or parameter not in golden:
            continue
        if config.PARAMETER_SOURCE_TYPE[parameter] == 'lab' and cycle.phase != 'filling':
            continue  # lab values only meaningfully compared while this drum is the one actually being fed
        if parameter in config.DRUM_PARAMETER_KEYS:
            entity_id = drum_id
        elif parameter in config.FRACTIONATOR_PARAMETER_KEYS:
            entity_id = registry.fractionator_id(unit_id)
        else:
            entity_id = registry.furnace_id(unit_id)
        predicted_value = predicted_params.get(parameter) if predicted_params else None
        dcu_alert_registry.sync_parameter(
            entity_id, drum_id, parameter, context[parameter], predicted_value, golden[parameter], cycle.elapsed_minutes,
            classifier_reading=classifier_reading,
        )

    if prediction is not None:
        dcu_alert_registry.sync_ml_prediction(drum_id, prediction, cycle.elapsed_minutes)

    kpi_pred = kpi_prediction.predict_final_kpis(drum_id)
    if kpi_pred is not None:
        dcu_alert_registry.sync_kpi_prediction(drum_id, kpi_pred, cycle.elapsed_minutes, classifier_reading=classifier_reading)
