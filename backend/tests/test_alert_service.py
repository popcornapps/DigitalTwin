"""Tests for app.services.alert_service.classify_predicted / classify_actual.

Plain stdlib unittest (matching the rest of this suite - no pytest in
requirements.txt). These two functions are the deterministic core of the
alerting decision, so the Normal/Warning/Critical boundaries - and especially
the warning-margin band edges - are pinned here so a change to the thresholds
can't slip through silently.

The margin is (hi - lo) * WARNING_MARGIN_FRACTION. With lo=0, hi=100 and the
current fraction of 0.15 the margin is 15, i.e. the Warning band is the outer
15% of the expected range on each side ([0,15) and (85,100]).
"""
import unittest

from app.config import WARNING_MARGIN_FRACTION
from app.services.alert_service import classify_actual, classify_predicted

LO, HI = 0.0, 100.0
MARGIN = (HI - LO) * WARNING_MARGIN_FRACTION  # 15.0 at the current fraction


class ClassifyPredictedTest(unittest.TestCase):
    def test_normal_point_and_interval_inside_band(self):
        # Point in the middle, whole CI inside the band -> Normal.
        self.assertEqual(classify_predicted(50, LO, HI, 45, 55), 'Normal')

    def test_critical_when_entire_interval_above_band(self):
        # ci_low > hi: the *whole* 90% interval is outside -> Critical.
        self.assertEqual(classify_predicted(110, LO, HI, 105, 120), 'Critical')

    def test_critical_when_entire_interval_below_band(self):
        # ci_high < lo: whole interval below the band -> Critical.
        self.assertEqual(classify_predicted(-10, LO, HI, -20, -1), 'Critical')

    def test_critical_takes_precedence_over_warning_margin(self):
        # Even though the point is near an edge, the CI gate fires first.
        self.assertEqual(classify_predicted(99, LO, HI, 101, 130), 'Critical')

    def test_warning_near_lower_edge(self):
        # Point inside the band but below lo+margin, CI still inside band.
        self.assertEqual(classify_predicted(10, LO, HI, 8, 20), 'Warning')

    def test_warning_near_upper_edge(self):
        self.assertEqual(classify_predicted(90, LO, HI, 85, 95), 'Warning')

    def test_band_edge_margin_is_exclusive_lower(self):
        # Exactly at lo+margin is NOT < lo+margin -> Normal (boundary belongs
        # to the Normal band).
        self.assertEqual(classify_predicted(LO + MARGIN, LO, HI, 10, 20), 'Normal')
        # A hair inside the margin -> Warning.
        self.assertEqual(classify_predicted(LO + MARGIN - 0.01, LO, HI, 10, 20), 'Warning')

    def test_band_edge_margin_is_exclusive_upper(self):
        self.assertEqual(classify_predicted(HI - MARGIN, LO, HI, 80, 90), 'Normal')
        self.assertEqual(classify_predicted(HI - MARGIN + 0.01, LO, HI, 80, 90), 'Warning')


class ClassifyActualTest(unittest.TestCase):
    def test_normal_mid_band(self):
        self.assertEqual(classify_actual(50, LO, HI), 'Normal')

    def test_critical_below_band(self):
        self.assertEqual(classify_actual(-0.01, LO, HI), 'Critical')

    def test_critical_above_band(self):
        self.assertEqual(classify_actual(100.01, LO, HI), 'Critical')

    def test_warning_inside_lower_margin(self):
        self.assertEqual(classify_actual(10, LO, HI), 'Warning')

    def test_warning_inside_upper_margin(self):
        self.assertEqual(classify_actual(90, LO, HI), 'Warning')

    def test_at_limit_is_warning_not_critical(self):
        # Exactly on lo/hi is not outside the band (not Critical), but it is
        # within the margin, so it's a Warning.
        self.assertEqual(classify_actual(LO, LO, HI), 'Warning')
        self.assertEqual(classify_actual(HI, LO, HI), 'Warning')

    def test_margin_boundary_is_normal(self):
        self.assertEqual(classify_actual(LO + MARGIN, LO, HI), 'Normal')
        self.assertEqual(classify_actual(HI - MARGIN, LO, HI), 'Normal')


if __name__ == '__main__':
    unittest.main()
