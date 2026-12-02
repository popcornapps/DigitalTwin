"""Tests for app.live.reasoning_common - the shared validate_llm_output guard
and the best-effort build_langfuse_callbacks helper.

validate_llm_output is the gate both reasoning agents apply before trusting a
model response, so an out-of-vocabulary urgency or a missing required field
must raise. build_langfuse_callbacks must be *best-effort*: if Langfuse can't
be set up it returns [] and logs, never raises (so a tracing outage is never
mistaken for an Azure failure).
"""
import logging
import sys
import unittest
from unittest.mock import patch

from app.live import reasoning_common
from app.live.reasoning_common import URGENCY_LEVELS, build_langfuse_callbacks, validate_llm_output

_FIELDS = ('alert_summary', 'urgency', 'recommended_action')


class ValidateLlmOutputTest(unittest.TestCase):
    def test_valid_output_passes(self):
        parsed = {'alert_summary': 'x', 'urgency': 'Monitor Closely', 'recommended_action': 'do y'}
        # Returns None and does not raise.
        self.assertIsNone(validate_llm_output(parsed, _FIELDS))

    def test_every_urgency_level_is_accepted(self):
        for level in URGENCY_LEVELS:
            parsed = {'alert_summary': 'x', 'urgency': level, 'recommended_action': 'y'}
            self.assertIsNone(validate_llm_output(parsed, _FIELDS))

    def test_bad_urgency_raises(self):
        parsed = {'alert_summary': 'x', 'urgency': 'ASAP', 'recommended_action': 'y'}
        with self.assertRaises(ValueError) as ctx:
            validate_llm_output(parsed, _FIELDS)
        self.assertIn('urgency', str(ctx.exception))

    def test_missing_urgency_key_raises(self):
        parsed = {'alert_summary': 'x', 'recommended_action': 'y'}
        with self.assertRaises(ValueError):
            validate_llm_output(parsed, _FIELDS)

    def test_missing_required_field_raises_and_names_it(self):
        parsed = {'alert_summary': 'x', 'urgency': 'Monitor Closely'}  # no recommended_action
        with self.assertRaises(ValueError) as ctx:
            validate_llm_output(parsed, _FIELDS)
        self.assertIn('recommended_action', str(ctx.exception))


class BuildLangfuseCallbacksTest(unittest.TestCase):
    def test_returns_empty_list_when_langfuse_import_fails(self):
        # Force `from langfuse import get_client` to raise by poisoning the
        # module in sys.modules (import of a None entry raises ImportError).
        # This pins the best-effort contract deterministically, independent of
        # whether langfuse happens to be installed in the test environment.
        logger = logging.getLogger('test.langfuse')
        with patch.dict(sys.modules, {'langfuse': None, 'langfuse.langchain': None}):
            with self.assertLogs(logger, level='WARNING') as logs:
                result = build_langfuse_callbacks('seed-123', logger)
        self.assertEqual(result, [])
        self.assertTrue(any('Langfuse' in m for m in logs.output))

    def test_always_returns_a_list(self):
        # Regardless of outcome the return type is a list (callers splat it
        # straight into invoke(config={'callbacks': ...})).
        result = build_langfuse_callbacks('seed-123', logging.getLogger('test.langfuse2'))
        self.assertIsInstance(result, list)

    def test_module_exposes_fixed_urgency_vocabulary(self):
        self.assertEqual(reasoning_common.URGENCY_LEVELS[0], 'Immediate Action Required')
        self.assertIn('Informational Only', reasoning_common.URGENCY_LEVELS)
        self.assertEqual(len(reasoning_common.URGENCY_LEVELS), 4)


if __name__ == '__main__':
    unittest.main()
