"""DCU Alert Reasoning Agent - the explanation layer for DCU's 3 alert
sources (current/predicted parameter deviation, ML fault classifier,
predicted final KPI). Mirrors app.live.llm_agent/kpi_llm_agent's exact
architecture - same Static/Agent-LLM toggle shape, same
StructuredAzureClientFactory, same deterministic-fallback-always-available
safety net, same honest reasoning_source reporting - and reuses that
generic infrastructure (StructuredAzureClientFactory, reasoning_common)
directly, since neither carries any Pharma-specific logic. Uses its OWN mode
toggle (app.dcu.ai_mode, not app.live.ai_mode), so neither the mode nor any
reasoning text ever crosses into Pharma's pipeline.

Does not decide whether an alert fires, its severity, or trigger_type - those
are already-computed facts (app.dcu.alert_service), passed in as context.
This module's only job is turning that evidence into likely_root_cause/
recommended_action/urgency/operational_impact.

Unlike Pharma's Deviation Agent, root-cause evidence here leans on the
EXISTING fault RandomForestClassifier's current prediction (already computed
every tick by app.dcu.ml) instead of a separate historical-signature ranking
system - DCU already has a dedicated model for "what's currently wrong", so
the reasoning layer uses that as evidence rather than re-deriving it.
"""
import logging

from langchain_core.messages import HumanMessage, SystemMessage

from app.dcu import ai_mode
from app.live.azure_llm_client import StructuredAzureClientFactory
from app.live.reasoning_common import URGENCY_LEVELS, build_langfuse_callbacks, validate_llm_output

logger = logging.getLogger(__name__)

_OUTPUT_FIELDS = ('likely_root_cause', 'recommended_action', 'urgency', 'operational_impact')

_client_factory = StructuredAzureClientFactory('DCU Alert Agent')


def _get_client():
    return _client_factory.get_client(_RESPONSE_SCHEMA)


_RESPONSE_SCHEMA = {
    'type': 'json_schema',
    'json_schema': {
        'name': 'dcu_alert_reasoning',
        'schema': {
            'type': 'object',
            'properties': {
                'likely_root_cause': {
                    'type': 'string',
                    'description': (
                        'ONE short sentence naming the most likely cause, using only the evidence given '
                        '(including the fault classifier reading if present), or "No strong signal for a '
                        'specific cause." if none fit.'
                    ),
                },
                'recommended_action': {
                    'type': 'string',
                    'description': (
                        'The single most important action, as ONE short imperative sentence. If more than '
                        'one is truly needed, at most 2-3 bullet lines separated by "\\n- ", each under 10 '
                        'words. No preamble.'
                    ),
                },
                'urgency': {'type': 'string', 'enum': URGENCY_LEVELS},
                'operational_impact': {
                    'type': 'string',
                    'description': 'ONE short sentence: what happens if this is ignored.',
                },
            },
            'required': list(_OUTPUT_FIELDS),
            'additionalProperties': False,
        },
        'strict': True,
    },
}

_SYSTEM_PROMPT = """You are a refinery operations assistant embedded in a Delayed Coker Unit (DCU) \
monitoring system. An alert has ALREADY been triggered by deterministic detection logic or a trained \
forecasting model - you are not deciding whether it fires, its severity, or its trigger type; those are \
given to you as facts. Your job is the reasoning layer only: turn the evidence you're given into a SHORT, \
scannable assessment a panel/process operator can read in a few seconds.

Write like a shift hand-off note, not a report. Every field is 1-2 short sentences (recommended_action may \
be up to 3 short bullet lines instead) - never a paragraph. Plain, direct, action-oriented words. No \
hedging ("it appears that"), no repeating a fact already stated in another field, no restating raw numbers \
already shown elsewhere on the page.

Rules:
- Use only the evidence provided below. Never invent a numeric value, a historical count, or a fault mode \
that isn't in the evidence.
- This is a simulated POC refinery - all data is synthetic. Do not claim real-world operational authority; \
phrase the recommended action as what a human operator should go verify or adjust.
- If the ML fault classifier's current reading is given, treat it as the strongest available root-cause \
evidence unless it directly conflicts with the rest of the evidence.
- Regardless of whether a root cause is clear, always give a real urgency level and one concrete next \
action.
- If you find yourself writing more than 2 sentences for a field, cut it down before answering."""


def _invoke(run_label: str, metadata: dict, user_prompt: str, fallback: dict) -> dict:
    """Shared Static/Agent-LLM/fallback mechanics for both reasoning
    functions below - returns the fallback (reasoning_source='static')
    unless Agent LLM mode is on AND the Azure call succeeds and validates."""
    if ai_mode.get_mode() == ai_mode.STATIC:
        return {**fallback, 'reasoning_source': 'static'}

    client = _get_client()
    if client is None:
        return {**fallback, 'reasoning_source': 'static'}

    callbacks = build_langfuse_callbacks(run_label, logger)
    try:
        parsed = client.invoke(
            [SystemMessage(content=_SYSTEM_PROMPT), HumanMessage(content=user_prompt)],
            config={'callbacks': callbacks, 'run_name': f'dcu-alert-reasoning-{run_label}', 'metadata': metadata},
        )
        validate_llm_output(parsed, _OUTPUT_FIELDS)
        return {**parsed, 'reasoning_source': 'llm'}
    except Exception:
        logger.exception('Azure OpenAI call failed for DCU alert reasoning; falling back to deterministic heuristic')
        return {**fallback, 'reasoning_source': 'static'}


def _fallback_parameter_reasoning(context: dict) -> dict:
    severity = context['severity']
    trigger_type = context['trigger_type']
    label = context['parameter_label']

    if severity == 'Critical':
        urgency = 'Immediate Action Required' if trigger_type != 'predicted' else 'Action Recommended Soon'
    else:
        urgency = 'Action Recommended Soon' if trigger_type != 'predicted' else 'Monitor Closely'

    classifier = context.get('classifier_reading')
    if classifier and classifier['predicted_class'] != 'Normal':
        likely_root_cause = (
            f"Consistent with the fault classifier's current read of \"{classifier['predicted_class']}\" "
            f"({classifier['top_probability']:.0%} confidence)."
        )
        recommended_action = f"Review {label} on {context['entity_id']} and investigate {classifier['predicted_class']}."
    else:
        likely_root_cause = 'No strong signal for a specific cause - the fault classifier currently reads Normal.'
        recommended_action = f"Review {label} on {context['entity_id']} against the Golden Cycle reference."

    operational_impact = (
        'Uncorrected, this increases the risk of an off-spec or abnormal drum cycle.'
        if trigger_type != 'predicted' else
        'If the forecast holds, this parameter will move outside its expected band within 30 minutes.'
    )
    return {
        'likely_root_cause': likely_root_cause, 'recommended_action': recommended_action,
        'urgency': urgency, 'operational_impact': operational_impact,
    }


def generate_parameter_alert_reasoning(context: dict) -> dict:
    """context: {entity_id, drum_id, parameter_label, unit, trigger_type,
    severity, current: {value, golden, status} | None,
    predicted: {value, golden, status} | None,
    classifier_reading: {predicted_class, top_probability} | None}"""
    fallback = _fallback_parameter_reasoning(context)
    lines = [
        f"Drum: {context['drum_id']}  Entity: {context['entity_id']}",
        f"Parameter: {context['parameter_label']} ({context['unit']})",
        f"Trigger type (already decided): {context['trigger_type']} (current / predicted / both)",
        f"Severity (already decided): {context['severity']}",
        '',
    ]
    current = context.get('current')
    if current:
        lines.append(
            f"Current reading: {current['value']:.2f} {context['unit']} vs Golden Cycle "
            f"{current['golden']:.2f} {context['unit']}, status = {current['status']}"
        )
    predicted = context.get('predicted')
    if predicted:
        lines.append(
            f"Model forecast 30 min ahead: {predicted['value']:.2f} {context['unit']} vs Golden Cycle "
            f"{predicted['golden']:.2f} {context['unit']}, status = {predicted['status']}"
        )
    classifier = context.get('classifier_reading')
    if classifier:
        lines.append(
            f"ML fault classifier's current read for this drum: \"{classifier['predicted_class']}\" "
            f"({classifier['top_probability']:.0%} confidence)"
        )
    else:
        lines.append('ML fault classifier currently reads "Normal" or has no prediction available.')
    lines.append('')
    lines.append(
        'Respond with: likely_root_cause (one sentence conclusion), recommended_action (imperative, up to '
        '3 short bullet lines), urgency (exactly one allowed level), operational_impact (one sentence).'
    )
    user_prompt = '\n'.join(lines)
    return _invoke(f"param-{context['entity_id']}-{context['parameter_label']}", {'drum_id': context['drum_id']}, user_prompt, fallback)


def _fallback_kpi_reasoning(context: dict) -> dict:
    severity = context['severity']
    label = context['kpi_label']
    urgency = 'Action Recommended Soon' if severity == 'Critical' else 'Monitor Closely'

    classifier = context.get('classifier_reading')
    co_flagged = context.get('co_flagged_kpis') or []
    if classifier and classifier['predicted_class'] != 'Normal':
        likely_root_cause = (
            f"Consistent with the fault classifier's current read of \"{classifier['predicted_class']}\" "
            f"({classifier['top_probability']:.0%} confidence)."
        )
    elif co_flagged:
        likely_root_cause = f"Also predicted abnormal this cycle: {', '.join(co_flagged)} - likely a shared cause."
    else:
        likely_root_cause = 'No strong signal for a specific cause from the fault classifier or other KPIs.'

    recommended_action = f"Review {context['drum_id']} on Process Monitoring and compare its trend against the Golden Cycle."
    operational_impact = f"If the forecast holds, this cycle's final {label} will fall short of the Golden Cycle reference."
    return {
        'likely_root_cause': likely_root_cause, 'recommended_action': recommended_action,
        'urgency': urgency, 'operational_impact': operational_impact,
    }


def generate_kpi_alert_reasoning(context: dict) -> dict:
    """context: {drum_id, kpi_label, severity, predicted, golden,
    classifier_reading: {predicted_class, top_probability} | None,
    co_flagged_kpis: list[str]}"""
    fallback = _fallback_kpi_reasoning(context)
    lines = [
        f"Drum: {context['drum_id']}",
        f"Predicted KPI: {context['kpi_label']}",
        f"Severity (already decided): {context['severity']}",
        '',
    ]
    if context.get('predicted') is not None and context.get('golden') is not None:
        lines.append(f"Predicted final value: {context['predicted']:.1f}%  Golden Cycle value: {context['golden']:.1f}%")
    else:
        lines.append('Predicted coke quality: Off-Spec Risk (predicted Sulphur/VCM would exceed spec).')
    classifier = context.get('classifier_reading')
    if classifier:
        lines.append(
            f"ML fault classifier's current read for this drum: \"{classifier['predicted_class']}\" "
            f"({classifier['top_probability']:.0%} confidence)"
        )
    co_flagged = context.get('co_flagged_kpis') or []
    if co_flagged:
        lines.append(f"Other KPIs also predicted abnormal this cycle: {', '.join(co_flagged)}")
    lines.append('')
    lines.append(
        'Respond with: likely_root_cause (one sentence conclusion), recommended_action (imperative, up to '
        '3 short bullet lines), urgency (exactly one allowed level), operational_impact (one sentence).'
    )
    user_prompt = '\n'.join(lines)
    return _invoke(f"kpi-{context['drum_id']}-{context['kpi_label']}", {'drum_id': context['drum_id']}, user_prompt, fallback)
