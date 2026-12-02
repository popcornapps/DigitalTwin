"""Golden set of representative reasoning contexts for the OFFLINE (static)
reasoning eval.

Each entry is an input context dict handed to one of the two static-fallback
reasoning functions:

- app.live.llm_agent.generate_alert_reasoning  (process-parameter deviations)
- app.live.kpi_llm_agent.generate_kpi_reasoning (KPI final-outcome predictions)

These are deliberately plain dicts (the same shape the real agents receive)
with NO Azure dependency - in Static mode both functions return their
deterministic template before any Azure client is constructed, so this set is
fully runnable offline and acts as the regression guardrail for prompt/format
changes.

To EXTEND: append a dict to ALERT_CONTEXTS or KPI_CONTEXTS below. Keep each
`context` minimal but valid for its fallback path (see the key notes inline),
give it a descriptive `name`, and the eval in
tests/test_static_reasoning_eval.py will automatically assert the shared
invariants (required fields present, urgency in the allowed vocabulary,
reasoning_source == 'static', non-empty strings) against it.
"""

# ---------------------------------------------------------------------------
# Deviation Agent (parameter alert) contexts.
# Required by the static fallback: severity, trigger_type, parameter_label.
# Optional: predicted{value, golden, status, confidence, time_to_breach_minutes},
#           root_cause_candidates[{scenario, batch_count, match_fraction,
#                                  recommended_action}].
# ---------------------------------------------------------------------------
ALERT_CONTEXTS = [
    {
        'name': 'critical_imminent_breach_with_history',
        'context': {
            'running_batch_id': 'RUN-HYD-101',
            'plant': 'Hyderabad Plant',
            'parameter_label': 'Product Bed Temperature',
            'unit': 'degC',
            'trigger_type': 'both',
            'severity': 'Critical',
            'predicted': {
                'value': 61.2, 'golden': 48.0, 'status': 'Critical',
                'confidence': 'High', 'time_to_breach_minutes': 8,
            },
            'root_cause_candidates': [
                {
                    'scenario': 'heater_overshoot',
                    'batch_count': 7,
                    'match_fraction': 1.0,
                    'recommended_action': 'Reduce heater setpoint and verify sensor calibration.',
                },
            ],
        },
        # time_to_breach < 15 + Critical -> Immediate Action Required.
        'expect_urgency': 'Immediate Action Required',
    },
    {
        'name': 'warning_predicted_no_history',
        'context': {
            'running_batch_id': 'RUN-HYD-102',
            'plant': 'Hyderabad Plant',
            'parameter_label': 'Flow Rate',
            'unit': 'm3/h',
            'trigger_type': 'predicted',
            'severity': 'Warning',
            'predicted': {
                'value': 420.0, 'golden': 500.0, 'status': 'Warning',
                'confidence': 'Medium', 'time_to_breach_minutes': 45,
            },
            'root_cause_candidates': [],
        },
        # Warning, time_to_breach >= 30 -> Monitor Closely.
        'expect_urgency': 'Monitor Closely',
    },
    {
        'name': 'current_only_warning_no_predicted_block',
        'context': {
            'running_batch_id': 'RUN-HYD-103',
            'plant': 'Hyderabad Plant',
            'parameter_label': 'Agitator RPM',
            'unit': 'rpm',
            'trigger_type': 'current',
            'severity': 'Warning',
            # No 'predicted' block at all (time_to_breach None) -> Monitor Closely.
        },
        'expect_urgency': 'Monitor Closely',
    },
]


# ---------------------------------------------------------------------------
# KPI Prediction Agent contexts.
# Required by the static fallback: status (normal|warning|critical), kpi_label,
# deviation_pct. Optional: components[...], weak_signal, kpi_formula_note.
# A component carries {name, parameters[...], contribution_estimate?, note?};
# each parameter carries {key, label, direction, current, golden, unit,
# deviation_score, weight_within_component}.
# ---------------------------------------------------------------------------
def _param(key, label, current, golden, unit, direction, deviation_score, weight):
    return {
        'key': key, 'label': label, 'current': current, 'golden': golden,
        'unit': unit, 'direction': direction, 'deviation_score': deviation_score,
        'weight_within_component': weight,
    }


KPI_CONTEXTS = [
    {
        'name': 'critical_yield_with_dominant_driver',
        'context': {
            'running_batch_id': 'RUN-HYD-201',
            'plant': 'Hyderabad Plant',
            'elapsed_minutes': 180,
            'kpi_label': 'Yield',
            'unit': '%',
            'predicted': 91.0,
            'golden': 98.0,
            'deviation_pct': -7.1,
            'status': 'critical',
            'confidence': 'High',
            'contributing_parameters': [],
            'components': [
                {
                    'name': 'Process Stability',
                    'contribution_estimate': 0.6,
                    'parameters': [
                        _param('temperature', 'Temperature', 72.0, 60.0, 'degC', 'above', 0.8, 0.9),
                    ],
                },
            ],
        },
        'expect_urgency': 'Immediate Action Required',
    },
    {
        'name': 'warning_weak_signal_formula_note',
        'context': {
            'running_batch_id': 'RUN-HYD-202',
            'plant': 'Hyderabad Plant',
            'elapsed_minutes': 60,
            'kpi_label': 'Total Energy',
            'unit': 'kWh',
            'predicted': 1250.0,
            'golden': 1180.0,
            'deviation_pct': 5.9,
            'status': 'warning',
            'confidence': 'Medium',
            'weak_signal': True,
            'kpi_formula_note': 'driven mainly by projected batch duration, which has no live sensor.',
            'components': [],
        },
        'expect_urgency': 'Action Recommended Soon',
    },
    {
        'name': 'normal_on_target',
        'context': {
            'running_batch_id': 'RUN-HYD-203',
            'plant': 'Hyderabad Plant',
            'elapsed_minutes': 240,
            'kpi_label': 'Assay Stability',
            'unit': '%',
            'predicted': 99.4,
            'golden': 99.5,
            'deviation_pct': -0.1,
            'status': 'normal',
            'confidence': 'High',
            'components': [],
        },
        'expect_urgency': 'Informational Only',
    },
]
