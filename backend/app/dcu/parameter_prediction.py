"""Live inference for the Parameter Prediction model (30-min-ahead forecast
of all 12 DCU process parameters) - see backend/scripts/dcu/
train-parameter-prediction-model/train_dcu_parameter_model.py for training.

Independent of app.dcu.ml (the fault RandomForestClassifier) - different
model file, different feature set (app.dcu.ml_features, not ml.py's own
smaller fault-classifier feature set), no shared code. Built entirely from
app.dcu.registry's already-public read methods (get_recent_telemetry,
get_cycle) - no change to registry.py itself.

Prediction is computed from a DRUM's combined context (its own 4 parameters
+ its unit's furnace's 7 + fractionator's 1, all ticking together - same
"one drum's combined snapshot" framing app.dcu.ml's fault classifier and
app.dcu.alert_service already use), even for the 8 non-drum-owned targets -
see predict_for_entity's own docstring for why that's fine for those.
"""
import json
import threading
from pathlib import Path

import joblib

from app.dcu import config, ml_bridge
from app.dcu.registry import drum_ids

MODEL_DIR = Path(__file__).resolve().parents[2] / 'models'
MODEL_PATH = MODEL_DIR / 'dcu_parameter_random_forest.joblib'
MANIFEST_PATH = MODEL_DIR / 'dcu_parameter_random_forest_manifest.json'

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
        _model = joblib.load(MODEL_PATH)
        _model.set_params(n_jobs=1)  # pin to one thread for inference, same convention as app.dcu.ml
        _manifest = json.loads(MANIFEST_PATH.read_text())


def predict_from_drum_context(drum_id: str) -> dict[str, float] | None:
    """Returns {parameter_key: predicted_value_30min} for all 12 parameters,
    using drum_id's own cycle progress/phase and its unit's combined
    telemetry history. None if the model isn't trained yet or there isn't
    enough history for any one of the 12 parameters (never a fabricated
    value - same 'no prediction until the window is real' rule Pharma's own
    ml_bridge follows)."""
    _load()
    if _model is None:
        return None
    feature_row = ml_bridge.build_live_feature_row(drum_id)
    if feature_row is None:
        return None
    try:
        x = [[feature_row[col] for col in _manifest['feature_columns']]]
    except KeyError:
        return None
    y = _model.predict(x)[0]
    return {
        target.replace('_target_30min', ''): round(float(value), 2)
        for target, value in zip(_manifest['target_columns'], y)
    }


def predict_for_entity(entity_id: str, kind: str, unit_id: str) -> dict[str, float] | None:
    """Predictions for whichever subset of the 12 parameters `entity_id`
    (furnace/fractionator/drum) actually owns. Furnace/fractionator
    predictions still need SOME drum's cycle context to run the one shared
    combined-context model - they borrow the unit's first drum's for this,
    which is fine: furnace/fractionator targets don't structurally depend on
    which drum supplied the context (they're independent signals that just
    happen to share a feature row with drum-owned ones, same simplification
    app.dcu.alert_service.check_entity already makes per-drum)."""
    if kind == 'drum':
        drum_id = entity_id
        owned_keys = config.DRUM_PARAMETER_KEYS
    else:
        drum_id = drum_ids(unit_id)[0]
        owned_keys = config.FURNACE_PARAMETER_KEYS if kind == 'furnace' else config.FRACTIONATOR_PARAMETER_KEYS

    prediction = predict_from_drum_context(drum_id)
    if prediction is None:
        return None
    return {key: prediction[key] for key in owned_keys if key in prediction}
