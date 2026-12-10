"""Bridges app.dcu.registry's already-public read methods to the rolling-
window feature builder in app.dcu.ml_features - same role Pharma's own
app.live.ml_bridge plays for its two regressors. Shared by both
app.dcu.parameter_prediction and app.dcu.kpi_prediction so the "read a
drum's combined recent history" logic exists in exactly one place.

Read-only - built entirely from get_recent_telemetry/get_cycle, which were
already public before this module existed. No change to registry.py.
"""
from app.dcu import config, ml_features
from app.dcu.registry import dcu_registry, fractionator_id, furnace_id, unit_of


def combined_recent_histories(drum_id: str) -> dict[str, list[float]]:
    """Trailing ROLLING_WINDOW_MINUTES of values for each of the 12
    parameters, read from whichever entity actually owns it (furnace/
    fractionator/this drum - see config.FURNACE_PARAMETER_KEYS/
    FRACTIONATOR_PARAMETER_KEYS/DRUM_PARAMETER_KEYS)."""
    uid = unit_of(drum_id)
    owner_entity = {
        **{k: furnace_id(uid) for k in config.FURNACE_PARAMETER_KEYS},
        **{k: fractionator_id(uid) for k in config.FRACTIONATOR_PARAMETER_KEYS},
        **{k: drum_id for k in config.DRUM_PARAMETER_KEYS},
    }
    readings_by_entity: dict[str, list] = {}
    histories: dict[str, list[float]] = {}
    for key, entity_id in owner_entity.items():
        if entity_id not in readings_by_entity:
            readings_by_entity[entity_id] = dcu_registry.get_recent_telemetry(entity_id)
        recent = readings_by_entity[entity_id][-ml_features.ROLLING_WINDOW_MINUTES:]
        histories[key] = [getattr(r, key) for r in recent if getattr(r, key) is not None]
    return histories


def build_live_feature_row(drum_id: str) -> dict[str, float] | None:
    """Feature row for drum_id's CURRENT cycle state - None if the cycle
    doesn't exist or any parameter's window is empty."""
    cycle = dcu_registry.get_cycle(drum_id)
    if cycle is None:
        return None
    histories = combined_recent_histories(drum_id)
    return ml_features.build_feature_row(histories, elapsed_minutes=cycle.elapsed_minutes, phase=cycle.phase)
