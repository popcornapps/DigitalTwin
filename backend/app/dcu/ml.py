"""Loads the separate DCU fault RandomForestClassifier (see
backend/scripts/dcu/train-model/train_dcu_fault_classifier.py) and runs it
against live registry state. Independent of app.config.load_model - no
shared code with Pharma's ML loading, even though the load is a near-
duplicate one-liner (deliberate per this project's process-separation rule).

SCOPE: this model was trained and evaluated entirely on synthetic simulated
data - see its own manifest's 'scope_disclaimer'. Its live predictions here
demonstrate the ML pipeline working end-to-end, not real-world fault-
detection accuracy.
"""
import json
import logging
import threading
from datetime import datetime, timezone
from pathlib import Path

import joblib
import psycopg2.extras

from app.db import connection
from app.dcu.registry import dcu_registry

logger = logging.getLogger(__name__)

MODEL_DIR = Path(__file__).resolve().parents[2] / 'models'
MODEL_PATH = MODEL_DIR / 'dcu_fault_random_forest_classifier.joblib'
MANIFEST_PATH = MODEL_DIR / 'dcu_fault_random_forest_classifier_manifest.json'

# Matches generate_dcu_fault_training_data.py's PHASE_INDEX exactly - kept in
# sync by hand (that script isn't imported here, same cross-module-constant
# convention app.live already uses for its own generator/live split).
PHASE_INDEX = {
    'warm_up': 0, 'filling': 1, 'steam_out': 2, 'cooling': 3, 'decoking': 4, 'inspection': 5, 'complete': 6,
}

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
            logger.warning('DCU fault classifier not found at %s - predictions disabled until trained', MODEL_PATH)
            return
        _model = joblib.load(MODEL_PATH)
        _model.set_params(n_jobs=1)  # pin to one thread for inference, same convention as app.config.load_model
        _manifest = json.loads(MANIFEST_PATH.read_text())


def _build_feature_row(drum_id: str) -> list[float] | None:
    context = dcu_registry.get_combined_context(drum_id)
    cycle = dcu_registry.get_cycle(drum_id)
    if not context or cycle is None:
        return None
    row = {
        **context,
        'furnace_tube_skin_temp_slope': dcu_registry.tube_skin_temp_slope(drum_id),
        'drum_fill_level_slope': dcu_registry.fill_level_slope(drum_id),
        'cycle_elapsed_vs_expected_ratio': dcu_registry.cycle_duration_vs_expected_ratio(drum_id),
        'drum_skin_temp_spread': dcu_registry.skin_temp_spread(drum_id),
        'phase_index': PHASE_INDEX.get(cycle.phase, 0),
    }
    try:
        return [row[col] for col in _manifest['feature_columns']]
    except KeyError:
        return None


def predict(drum_id: str) -> dict | None:
    """Returns {'predicted_class', 'class_probabilities', 'model_version'} or
    None if the model isn't trained yet or not enough live data exists."""
    _load()
    if _model is None:
        return None
    feature_row = _build_feature_row(drum_id)
    if feature_row is None:
        return None
    probabilities = _model.predict_proba([feature_row])[0]
    classes = list(_model.classes_)
    predicted_class = classes[int(probabilities.argmax())]
    return {
        'predicted_class': predicted_class,
        'class_probabilities': {cls: round(float(p), 4) for cls, p in zip(classes, probabilities)},
        'model_version': _manifest.get('trained_at', 'unknown'),
    }


def predict_and_record(drum_id: str) -> dict | None:
    """Predicts once and persists the result to dcu_ml_predictions - the
    single entry point scheduler.py/alert_service.py should call, so a tick
    never runs the model twice for the same drum."""
    prediction = predict(drum_id)
    if prediction is None:
        return None
    cycle = dcu_registry.get_cycle(drum_id)
    with connection() as conn, conn.cursor() as cur:
        cur.execute(
            'INSERT INTO dcu_ml_predictions (entity_id, cycle_id, predicted_at, elapsed_minutes, '
            'predicted_class, class_probabilities, model_version) VALUES (%s,%s,%s,%s,%s,%s,%s)',
            (
                drum_id, cycle.cycle_id if cycle else None, datetime.now(timezone.utc),
                cycle.elapsed_minutes if cycle else 0, prediction['predicted_class'],
                psycopg2.extras.Json(prediction['class_probabilities']), prediction['model_version'],
            ),
        )
        conn.commit()
    return prediction
