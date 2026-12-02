"""Unit tests for the pure, side-effect-free helpers in the synthetic-KPI
generator (SC18). The generator lives in a hyphenated directory (not an
importable package name), so it's loaded by file path. Importing it does NOT
open a DB connection or run the generation body (that's under __main__), so
these tests are hermetic.
"""
import importlib.util
import unittest
from pathlib import Path

import numpy as np

_GEN_PATH = (
    Path(__file__).resolve().parents[1]
    / 'scripts' / 'generate-synthetic-kpi-data' / 'generate_synthetic_kpi_data.py'
)
_spec = importlib.util.spec_from_file_location('generate_synthetic_kpi_data', _GEN_PATH)
gen = importlib.util.module_from_spec(_spec)
_spec.loader.exec_module(gen)


class WindowStatsTest(unittest.TestCase):
    def test_increasing_series_stats(self):
        s = gen._window_stats(np.array([1.0, 2.0, 3.0, 4.0, 5.0]))
        self.assertEqual(s['current'], 5.0)
        self.assertAlmostEqual(s['mean'], 3.0)
        self.assertEqual(s['min'], 1.0)
        self.assertEqual(s['max'], 5.0)
        self.assertAlmostEqual(s['slope'], 1.0)   # perfectly linear, unit step
        self.assertAlmostEqual(s['std'], np.sqrt(2.0))

    def test_flat_series_has_zero_slope_and_std(self):
        s = gen._window_stats(np.array([7.0, 7.0, 7.0]))
        self.assertEqual(s['slope'], 0.0)
        self.assertEqual(s['std'], 0.0)
        self.assertEqual(s['mean'], 7.0)


class RowWeightTest(unittest.TestCase):
    def test_normal_batch_is_full_weight(self):
        # No onset => a Normal batch: "stays Normal" is correct from any point.
        self.assertEqual(gen._row_weight(10, None, 300), 1.0)

    def test_before_onset_is_ambiguous_weight(self):
        self.assertEqual(gen._row_weight(50, 100.0, 300), gen.AMBIGUOUS_ROW_WEIGHT)

    def test_at_onset_is_ambiguous_and_ramps_to_full(self):
        onset, duration = 100.0, 300
        self.assertAlmostEqual(gen._row_weight(int(onset), onset, duration), gen.AMBIGUOUS_ROW_WEIGHT)
        # By the end of the batch the weight has ramped to 1.0.
        self.assertAlmostEqual(gen._row_weight(duration, onset, duration), 1.0)
        # Monotonically non-decreasing between onset and end.
        mid = gen._row_weight(200, onset, duration)
        self.assertTrue(gen.AMBIGUOUS_ROW_WEIGHT <= mid <= 1.0)


if __name__ == '__main__':
    unittest.main()
