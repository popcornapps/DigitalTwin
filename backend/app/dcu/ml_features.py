"""Shared rolling-window feature engineering for the Parameter Prediction and
KPI Prediction models (app.dcu.parameter_prediction / app.dcu.kpi_prediction)
- same general shape Pharma's app.live.ml_bridge computes for its own two
regressors (current/mean/std/min/max/slope over a trailing window, plus
elapsed_minutes and phase_index).

Independent of app.dcu.ml's fault-classifier feature set, which uses a
different, smaller set of engineered features (2 slopes + a duration ratio +
a spread) and is NOT changed by this module.

Pure functions only - no DB, no registry import - so the exact same code
computes features for live inference (fed from app.dcu.registry's already-
public get_recent_telemetry) and for offline training-data generation (fed
from a standalone simulator run's own in-memory history), which is what
keeps training and serving features identical.
"""
from app.dcu import config

ROLLING_WINDOW_MINUTES = 30
FEATURE_STAT_SUFFIXES = ('current', 'mean_30', 'std_30', 'min_30', 'max_30', 'slope_30')

# Matches generate_dcu_fault_training_data.py's PHASE_INDEX exactly (kept in
# sync by hand, same cross-module-constant convention app.dcu.ml already uses).
PHASE_INDEX = {
    'warm_up': 0, 'filling': 1, 'steam_out': 2, 'cooling': 3, 'decoking': 4, 'inspection': 5, 'complete': 6,
}


def _stats(values: list[float]) -> tuple[float, float, float, float, float, float]:
    """(current, mean, std, min, max, slope) over the given trailing window.
    slope is an ordinary-least-squares fit over ALL n points (not just the
    two endpoints) - substantially less sensitive to per-reading noise than
    an endpoints-only estimate, which matters here since several DCU
    parameters (e.g. drum_fill_level during 'filling') carry a real, almost
    perfectly linear ramp whose rate directly implies the cycle's own
    randomized duration - a noisy slope estimate was masking that signal."""
    n = len(values)
    current = values[-1]
    mean = sum(values) / n
    variance = sum((v - mean) ** 2 for v in values) / n
    std = variance ** 0.5
    lo, hi = min(values), max(values)
    if n < 2:
        slope = 0.0
    else:
        x_mean = (n - 1) / 2.0
        covariance = sum((i - x_mean) * (v - mean) for i, v in enumerate(values))
        x_variance = sum((i - x_mean) ** 2 for i in range(n))
        slope = covariance / x_variance if x_variance > 0 else 0.0
    return current, mean, std, lo, hi, slope


def feature_columns() -> list[str]:
    cols = []
    for key in config.ALL_PARAMETER_KEYS:
        cols += [f'{key}_{suffix}' for suffix in FEATURE_STAT_SUFFIXES]
    return cols + ['elapsed_minutes', 'phase_index']


def target_columns() -> list[str]:
    return [f'{key}_target_30min' for key in config.ALL_PARAMETER_KEYS]


def build_feature_row(histories: dict[str, list[float]], elapsed_minutes: int, phase: str) -> dict[str, float] | None:
    """histories: {parameter_key: [values over the trailing window, oldest
    first, at least 1 entry]} for all 12 keys - the caller (live inference or
    offline generation) assembles each parameter's own trailing window from
    whichever entity actually owns it (furnace/fractionator/drum - see
    config.FURNACE_PARAMETER_KEYS/FRACTIONATOR_PARAMETER_KEYS/
    DRUM_PARAMETER_KEYS). Returns None if any parameter's window is empty -
    not enough history yet, never a fabricated feature value."""
    row: dict[str, float] = {}
    for key in config.ALL_PARAMETER_KEYS:
        values = histories.get(key)
        if not values:
            return None
        current, mean, std, lo, hi, slope = _stats(values)
        row[f'{key}_current'] = current
        row[f'{key}_mean_30'] = mean
        row[f'{key}_std_30'] = std
        row[f'{key}_min_30'] = lo
        row[f'{key}_max_30'] = hi
        row[f'{key}_slope_30'] = slope
    row['elapsed_minutes'] = elapsed_minutes
    row['phase_index'] = PHASE_INDEX.get(phase, 0)
    return row
