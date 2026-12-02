"""Offline AI-eval / regression guardrail for the STATIC reasoning fallback.

Runs the deterministic (no-Azure) reasoning path for every context in
evals.golden_set and asserts the invariants that must hold no matter how the
prompts or templates are edited:

  1. every required output field is present,
  2. `urgency` is one of reasoning_common.URGENCY_LEVELS,
  3. `reasoning_source == 'static'` (we forced Static mode - no Azure was called),
  4. every string field is non-empty / non-whitespace,
  5. the per-context expected urgency (the mapping the static heuristic encodes)
     still holds - this is what catches an accidental change to the
     severity/status -> urgency logic.

Why this is safe offline: generate_alert_reasoning / generate_kpi_reasoning
both check `if ai_mode.get_mode() == ai_mode.STATIC: return fallback` and
return BEFORE any Azure client is constructed (see those functions). We force
STATIC in setUp and restore the previous mode in tearDown so this test never
touches the network and never leaks mode state into other tests.

A SKIPPED placeholder documents the real LLM-mode eval, which needs live Azure
credentials and a labeled dataset and therefore cannot run in CI/offline.
"""
import unittest

from app.live import ai_mode, kpi_llm_agent, llm_agent
from app.live.reasoning_common import URGENCY_LEVELS
from evals.golden_set import ALERT_CONTEXTS, KPI_CONTEXTS

_ALERT_REQUIRED = (
    'alert_summary', 'trigger_explanation', 'urgency',
    'likely_root_cause', 'recommended_action', 'operational_impact',
)
_KPI_REQUIRED = (
    'kpi_summary', 'deviation_explanation', 'urgency',
    'recommended_action', 'operational_impact',
)


class _StaticModeEvalBase(unittest.TestCase):
    def setUp(self):
        self._prev_mode = ai_mode.get_mode()
        ai_mode.set_mode(ai_mode.STATIC)

    def tearDown(self):
        ai_mode.set_mode(self._prev_mode)

    def _assert_invariants(self, output, required_fields, expected_urgency):
        for field in required_fields:
            self.assertIn(field, output, f'missing required field {field!r}')
            self.assertIsInstance(output[field], str)
            self.assertTrue(output[field].strip(), f'field {field!r} is empty')
        self.assertIn(output['urgency'], URGENCY_LEVELS)
        self.assertEqual(output['reasoning_source'], 'static')
        if expected_urgency is not None:
            self.assertEqual(output['urgency'], expected_urgency)


class StaticAlertReasoningEvalTest(_StaticModeEvalBase):
    def test_golden_alert_contexts(self):
        self.assertTrue(ALERT_CONTEXTS, 'golden alert set is empty')
        for entry in ALERT_CONTEXTS:
            with self.subTest(case=entry['name']):
                output = llm_agent.generate_alert_reasoning(entry['context'])
                self._assert_invariants(output, _ALERT_REQUIRED, entry.get('expect_urgency'))


class StaticKpiReasoningEvalTest(_StaticModeEvalBase):
    def test_golden_kpi_contexts(self):
        self.assertTrue(KPI_CONTEXTS, 'golden KPI set is empty')
        for entry in KPI_CONTEXTS:
            with self.subTest(case=entry['name']):
                output = kpi_llm_agent.generate_kpi_reasoning(entry['context'])
                self._assert_invariants(output, _KPI_REQUIRED, entry.get('expect_urgency'))


class LiveLlmReasoningEvalTest(unittest.TestCase):
    @unittest.skip(
        'LLM-mode eval requires live AZURE_OPENAI_* credentials and a labeled '
        'golden dataset with reference answers for scoring (faithfulness / '
        'format adherence). Not run offline or in CI. To implement: set '
        'ai_mode.AGENT_LLM, run generate_alert_reasoning / generate_kpi_reasoning '
        'against the labeled set, and score outputs against the references '
        '(e.g. urgency-exact-match + an LLM-as-judge rubric for the prose fields).'
    )
    def test_llm_mode_against_labeled_dataset(self):  # pragma: no cover
        raise NotImplementedError


if __name__ == '__main__':
    unittest.main()
