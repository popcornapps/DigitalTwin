"""Live inference for the KPI Prediction model (final-cycle outcome forecast:
Coke Yield, Drum Cycle Time, Drum Utilization, Furnace Efficiency, Sulphur%,
VCM%) - see backend/scripts/dcu/train-kpi-prediction-model/
train_dcu_kpi_model.py for training.

Independent of app.dcu.ml (fault classifier) and app.dcu.parameter_prediction
(30-min-ahead forecast) - different model file, no shared code beyond
app.dcu.ml_bridge/ml_features (the same rolling-window feature builder both
predictors use).

Confidence mirrors Pharma's app.live.kpi_prediction_agent: the forest's own
tree-spread agreement, capped by how much of a NOMINAL cycle has actually
elapsed so far (an early-cycle prediction can't read as confident just
because the trees happen to agree) - same two-factor idea, DCU's own nominal
duration instead of Pharma's 385-minute one.

Coke Quality is derived downstream from the predicted Sulphur%/VCM%, reusing
the exact same off-spec/margin formulas already used for Golden Cycle
scoring (app.dcu.config.COKE_SULPHUR_SPEC_MAX_PCT/COKE_VCM_SPEC_MAX_PCT) -
not a new quality concept.
"""
import json
import threading
from pathlib import Path

import numpy as np

from app.dcu import config, ml_bridge

MODEL_DIR = Path(__file__).resolve().parents[2] / 'models'
MODEL_PATH = MODEL_DIR / 'dcu_kpi_random_forest.joblib'
MANIFEST_PATH = MODEL_DIR / 'dcu_kpi_random_forest_manifest.json'

NOMINAL_TOTAL_DURATION = sum(config.NOMINAL_DRUM_PHASE_DURATIONS.values())
EARLY_FRACTION = 0.25
MID_FRACTION = 0.55
CONFIDENCE_RANK = {'Low': 0, 'Medium': 1, 'High': 2}

_model = None
_manifest: dict | None = None
_load_attempted = False
_load_lock = threading.Lock()


def _load() -> None:
    global _model, _manifest, _load_attempted
    with _load_lock:
        if _load_attempted:
            return
        _load_attempted = True
        if not MODEL_PATH.exists():
            return
        import joblib
        _model = joblib.load(MODEL_PATH)
        _model.set_params(n_jobs=1)
        _manifest = json.loads(MANIFEST_PATH.read_text())


def _evidence_ceiling(elapsed_minutes: int) -> str:
    fraction = elapsed_minutes / NOMINAL_TOTAL_DURATION
    if fraction < EARLY_FRACTION:
        return 'Low'
    if fraction < MID_FRACTION:
        return 'Medium'
    return 'High'


def _tree_confidence(ci_low: float, ci_high: float, value: float) -> str:
    if not value:
        return 'Low'
    ratio = abs(ci_high - ci_low) / abs(value)
    if ratio < 0.1:
        return 'High'
    if ratio < 0.3:
        return 'Medium'
    return 'Low'


def predict_final_kpis(drum_id: str) -> dict | None:
    """Returns {target_name: {'predicted', 'ci_low', 'ci_high', 'confidence'}}
    for all 6 targets, plus a derived 'quality' block - or None if the model
    isn't trained yet or there isn't enough live history."""
    _load()
    if _model is None:
        return None
    feature_row = ml_bridge.build_live_feature_row(drum_id)
    if feature_row is None:
        return None
    try:
        x = np.array([[feature_row[col] for col in _manifest['feature_columns']]], dtype=np.float32)
    except KeyError:
        return None

    tree_preds = np.stack([tree.predict(x, check_input=False) for tree in _model.estimators_])[:, 0, :]
    point_pred = tree_preds.mean(axis=0)
    ci_low = np.percentile(tree_preds, 5, axis=0)
    ci_high = np.percentile(tree_preds, 95, axis=0)

    elapsed_minutes = int(feature_row['elapsed_minutes'])
    ceiling = _evidence_ceiling(elapsed_minutes)

    kpis: dict[str, dict] = {}
    for i, target in enumerate(_manifest['target_columns']):
        key = target.replace('_final', '')
        tree_conf = _tree_confidence(float(ci_low[i]), float(ci_high[i]), float(point_pred[i]))
        confidence = tree_conf if CONFIDENCE_RANK[tree_conf] <= CONFIDENCE_RANK[ceiling] else ceiling
        kpis[key] = {
            'predicted': round(float(point_pred[i]), 2),
            'ci_low': round(float(ci_low[i]), 2),
            'ci_high': round(float(ci_high[i]), 2),
            'confidence': confidence,
        }

    sulphur_pct = kpis['sulphur_pct']['predicted']
    vcm_pct = kpis['vcm_pct']['predicted']
    sulphur_margin_pct = (config.COKE_SULPHUR_SPEC_MAX_PCT - sulphur_pct) / config.COKE_SULPHUR_SPEC_MAX_PCT * 100.0
    vcm_margin_pct = (config.COKE_VCM_SPEC_MAX_PCT - vcm_pct) / config.COKE_VCM_SPEC_MAX_PCT * 100.0
    quality_margin_pct = round(min(sulphur_margin_pct, vcm_margin_pct), 2)
    kpis['quality'] = {
        'off_spec_predicted': sulphur_pct > config.COKE_SULPHUR_SPEC_MAX_PCT or vcm_pct > config.COKE_VCM_SPEC_MAX_PCT,
        'quality_margin_pct': quality_margin_pct,
        'confidence': kpis['sulphur_pct']['confidence'],
    }
    return kpis
