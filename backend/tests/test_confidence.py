"""Tests for app.live.confidence - the deterministic root-cause/recommendation
confidence scoring. Pure functions over plain dicts (no DB, no Azure), so the
exact percentage, level bucket, and explanation wording are all pinned here.

Scoring recap (from the module): combined = 0.7*match_fraction +
0.3*min(batch_count/10, 1.0), pct = round(combined*100); level buckets are
>=70 High, >=40 Medium, else Low.
"""
import unittest

from app.live import confidence


def _candidate(match_fraction, batch_count):
    return {'match_fraction': match_fraction, 'batch_count': batch_count}


class LevelForTest(unittest.TestCase):
    def test_high_boundary(self):
        self.assertEqual(confidence._level_for(70), 'High')
        self.assertEqual(confidence._level_for(69), 'Medium')

    def test_medium_boundary(self):
        self.assertEqual(confidence._level_for(40), 'Medium')
        self.assertEqual(confidence._level_for(39), 'Low')

    def test_extremes(self):
        self.assertEqual(confidence._level_for(100), 'High')
        self.assertEqual(confidence._level_for(0), 'Low')


class ScoreRootCauseTest(unittest.TestCase):
    def test_no_candidates_returns_low_no_match(self):
        result = confidence.score_root_cause([])
        self.assertEqual(result['confidence_pct'], 15)
        self.assertEqual(result['confidence_level'], 'Low')
        self.assertIn('No historical batch', result['explanation'])

    def test_no_candidates_returns_independent_copy(self):
        # The function returns dict(_NO_MATCH_CONFIDENCE) - mutating the result
        # must not corrupt the module-level constant for the next caller.
        result = confidence.score_root_cause([])
        result['confidence_pct'] = 999
        self.assertEqual(confidence._NO_MATCH_CONFIDENCE['confidence_pct'], 15)

    def test_full_match_full_evidence_is_high_100(self):
        result = confidence.score_root_cause([_candidate(1.0, 10)])
        self.assertEqual(result['confidence_pct'], 100)
        self.assertEqual(result['confidence_level'], 'High')
        self.assertIn('Full historical signature match (100%)', result['explanation'])
        self.assertIn('10 historical batches', result['explanation'])

    def test_partial_match_single_batch_singular_word_and_level(self):
        # 0.7*0.5 + 0.3*(1/10) = 0.35 + 0.03 = 0.38 -> 38 -> Low, partial branch.
        result = confidence.score_root_cause([_candidate(0.5, 1)])
        self.assertEqual(result['confidence_pct'], 38)
        self.assertEqual(result['confidence_level'], 'Low')
        self.assertIn('Partial historical match (50%', result['explanation'])
        self.assertIn('1 historical batch', result['explanation'])  # singular
        self.assertNotIn('1 historical batches', result['explanation'])

    def test_weak_match_branch(self):
        # match_fraction 0.3 (<0.5) -> weak branch; 0.7*0.3 + 0.3*1 = 0.51 -> 51 Medium.
        result = confidence.score_root_cause([_candidate(0.3, 10)])
        self.assertEqual(result['confidence_pct'], 51)
        self.assertEqual(result['confidence_level'], 'Medium')
        self.assertIn('Weak historical match', result['explanation'])

    def test_batch_count_above_full_evidence_is_capped(self):
        # evidence_strength is min(batch_count/10, 1.0) - 20 batches == 10.
        capped = confidence.score_root_cause([_candidate(1.0, 20)])
        exact = confidence.score_root_cause([_candidate(1.0, 10)])
        self.assertEqual(capped['confidence_pct'], exact['confidence_pct'])

    def test_only_top_candidate_is_scored(self):
        # The ranked list is best-first; only candidates[0] drives the score.
        result = confidence.score_root_cause([_candidate(1.0, 10), _candidate(0.0, 1)])
        self.assertEqual(result['confidence_pct'], 100)


class ScoreRecommendationTest(unittest.TestCase):
    def test_mirrors_root_cause_pct_and_level(self):
        root = {'confidence_pct': 82, 'confidence_level': 'High'}
        rec = confidence.score_recommendation(root)
        self.assertEqual(rec['confidence_pct'], 82)
        self.assertEqual(rec['confidence_level'], 'High')
        self.assertIn('82%', rec['explanation'])
        self.assertIn('high-confidence', rec['explanation'])


if __name__ == '__main__':
    unittest.main()
