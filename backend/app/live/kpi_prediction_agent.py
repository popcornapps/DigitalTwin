"""The KPI Prediction & Deviation Agent - predicts each running batch's FINAL
Yield, Quality Score, SEC, OEE, and Total Energy (not a 30-min-ahead
snapshot) from the last 30 minutes of process parameters available at any
point in the batch, compares each to the Golden Batch's final target,
classifies Normal/Warning/Critical, ranks the process parameters most
responsible, and generates a corrective recommendation.

End-of-batch, not 30-min-ahead: an earlier version of this agent predicted a
KPI "snapshot" 30 minutes into the future, mirroring the Process Parameter
Deviation Agent's rolling horizon. That was the wrong framing - Yield/
Quality Score/SEC/OEE/Total Energy are inherently single, end-of-batch
outcomes (a batch has one final yield, not a yield-at-every-minute), unlike
Temperature/Pressure/Flow Rate/Agitator RPM, which are genuinely continuous
signals. Predicting a batch's final outcome from in-process data ("soft
sensing") is standard practice in batch-manufacturing ML. This agent's INPUT
is unchanged from that earlier version - still the last 30-minute trailing
window - only what the model's output represents changed. Predictions made
early in a batch are honestly less reliable than ones made later (a row
sampled before a parameter's drift onset looks statistically identical to a
Normal batch, yet the eventual outcome may differ) - this is communicated
through the existing confidence score, not hidden behind a stronger gate.

Scope: this agent only ever serves Hyderabad Plant / Paracetamol 500mg -
the only plant/product the live-batch subsystem simulates at all (see
backend/app/live/config.py's PLANTS and registry.py's hardcoded product
string). The underlying model is trained on synthetic data generated for
exactly that plant/product (see scripts/generate-synthetic-kpi-data/
generate_synthetic_kpi_data.py's PLANT/PRODUCT constants).

Computed on demand (called from app.routers.kpi_prediction, not wired into
live/scheduler.py's per-tick loop). Reads compute_live_feature_row (the
model's input features) and get_recent_readings (raw readings, for
residual-based root-cause scoring - see _residual_stats) from the existing
live pipeline - pure, read-only, never mutated - plus
live_config.get_parameter_config()'s upper/lower limits (Postgres-backed
reference data) for the deviation-score normalization scale, and
golden_reference.py for both the final-KPI comparison target and the
root-cause baseline (see below) - the same shared module
deviation_agent.py uses, so all three comparisons on this page read from
the same real PAR-GOLDEN data.

Root-cause ranking measures each parameter's deviation against PAR-GOLDEN's
own ACTUAL recorded value at that same elapsed minute (golden_reference.
golden_value_at), not a single flat constant - process parameters
legitimately sit far from any one constant depending on phase (e.g. Flow
Rate is 0 before the transfer phase, Agitator RPM is 0 during drying), and
PAR-GOLDEN's own real trajectory already captures that phase-dependence
empirically. Comparing against a flat constant would flag every early-phase
batch as a severe deviation regardless of whether anything is actually
wrong - the same "100% of batches falsely flagged" bug class app.config's
DRYING_WINDOW_* constants were introduced to prevent for the real pipeline.
(This used to be computed from hardcoded phase-correct baseline formulas
ported from simulator.py, requiring this batch's own inferred phase
boundaries - replaced with a direct PAR-GOLDEN lookup for consistency with
the rest of this page, and because it's simpler: no boundary-inference
needed when comparing directly against a real recorded batch.) This
root-cause logic is unrelated to the KPI's prediction horizon and was
unchanged by the 30-min-ahead -> end-of-batch reframing.

The model itself is trained on fully synthetic data - see that script's
module docstring for why: none of these 5 KPIs have genuine within-batch
temporal signal in the real historical data, so the synthetic generator
defines that relationship explicitly instead of trying to learn one that
doesn't exist - and does so through the same physical dependency chain the
real historical generator uses (Process Parameters -> Stability ->
Yield/Energy/Assay -> OEE), not independent per-KPI formulas. Only the
model itself is synthetic-trained; the comparison target (golden_reference.
golden_final_kpis) is PAR-GOLDEN's real recorded outcome, not a synthetic
one - the two were already close in practice (e.g. real Yield 99.77% vs the
old computed-ideal 100.0%), confirming the synthetic generator was well
calibrated to the real golden batch in the first place.
"""
import concurrent.futures
import json
import os
import threading

import numpy as np

from app.config import MODEL_DIR, PARAMETER_LABELS, PARAMETER_UNITS, load_model
from app.live import ai_mode, config as live_config
from app.live import golden_reference
from app.live import kpi_llm_agent
from app.live.ml_bridge import compute_live_feature_row
from app.live.service import get_recent_readings

# AUTHORITATIVE: the 12-parameter model is the single source of truth for KPI
# prediction (scripts/train-synthetic-kpi-model/train_synthetic_kpi_model_12param.py).
# The original 4-parameter synthetic_kpi_random_forest.joblib/manifest are
# DEPRECATED and unused - nothing in the live app references them. Do not add
# new 4-param code paths; retrain/extend only the 12-param pipeline.
MODEL_PATH = MODEL_DIR / 'synthetic_kpi_random_forest_12param.joblib'
MANIFEST_PATH = MODEL_DIR / 'synthetic_kpi_random_forest_12param_manifest.json'

KPI_LABELS = {
    'yield_pct': 'Yield',
    'quality_score_pct': 'Quality Score',
    'sec_kwh_per_kg': 'Specific Energy Consumption (SEC)',
    'oee_pct': 'OEE',
    'total_energy_kwh': 'Total Energy Consumption',
}
KPI_UNITS = {
    'yield_pct': '%', 'quality_score_pct': '%', 'sec_kwh_per_kg': 'kWh/kg', 'oee_pct': '%', 'total_energy_kwh': 'kWh',
}
# SEC and Total Energy are the two KPIs here where LOWER is better (less
# energy consumed) - every other KPI is higher-is-better. This flips how
# "deviation" maps to Normal/Warning/Critical below.
LOWER_IS_BETTER = {
    'yield_pct': False, 'quality_score_pct': False, 'sec_kwh_per_kg': True, 'oee_pct': False, 'total_energy_kwh': True,
}

WARNING_THRESHOLD_PCT = 5.0
CRITICAL_THRESHOLD_PCT = 15.0

# Which process parameters actually feed each KPI's formula, and how much
# weight each carries - mirrors the REAL formula chain in
# scripts/generate-synthetic-kpi-data/generate_synthetic_kpi_data.py's
# compute_final_kpis (the model's own training labels), not an independent
# guess. Previously this agent ranked all 12 parameters by raw deviation
# alone and reused the same top-3 list for every KPI, which is why a
# parameter with zero real connection to a KPI (e.g. Agitator RPM for
# Quality Score) could show up as its "leading driver."
#
# 8 of 12 parameters appear here as of the 12-parameter causal-formula
# revision: the original 4 (temperature/process_pressure/flow_rate/
# agitator_rpm) plus 4 newly-causal support parameters (filter_
# differential_pressure/shaker_vibration_frequency/inlet_air_humidity/
# compressed_air_pressure) - added to the generator because their
# baseline/noise is independent of the original 4 (not derived from another
# parameter's instantaneous value), so their deviation is a genuine
# independent signal, not a correlated pass-through. The remaining 4
# (exhaust_air_temp/product_bed_temp/chamber_differential_pressure/
# ahu_damper_position) still carry NO weight anywhere below, on purpose:
# their baseline is computed FROM temperature's/flow_rate's own value every
# tick, so they already echo those parameters' deviations - giving them
# their own weight too would double-count the same root cause under two
# names (see that generator's module docstring for the full reasoning).
# Every coefficient below is copied directly from compute_final_kpis, not
# re-derived - if that formula changes, this must change with it.
KPI_PARAMETER_WEIGHTS: dict[str, dict[str, float]] = {
    # yield_loss_frac = 0.35*(1-stability_frac) + 0.15*agitator_dev
    #                   + 0.03*filter_dp_dev + 0.02*shaker_dev
    # stability_frac is an equal-weighted average of the first 3.
    'yield_pct': {
        'temperature': 0.35 / 3, 'process_pressure': 0.35 / 3, 'flow_rate': 0.35 / 3,
        'agitator_rpm': 0.15,
        'filter_differential_pressure': 0.03, 'shaker_vibration_frequency': 0.02,
    },
    # assay_relevant_dev = 0.6*Temp + 0.2*Pressure + 0.2*FlowRate
    #                      + 0.03*filter_dp_dev + 0.02*shaker_dev + 0.02*humidity_dev
    # Temperature-weighted core, unchanged from before this revision; the 3
    # new terms are added on top, not carved out of the core (see the
    # generator's module docstring on why the core weights stay untouched).
    'quality_score_pct': {
        'temperature': 0.6, 'process_pressure': 0.2, 'flow_rate': 0.2,
        'filter_differential_pressure': 0.03, 'shaker_vibration_frequency': 0.02, 'inlet_air_humidity': 0.02,
    },
    # instability_penalty = 0.5*(1-stability_frac)
    #                       + 0.06*filter_dp_dev + 0.04*humidity_dev + 0.02*compressed_air_dev
    # Agitator RPM plays no role in Energy at all - unchanged. Energy/
    # OEE-Availability also scale with final batch duration, which isn't a
    # parameter - see KPI_CONTEXT_NOTES.
    'total_energy_kwh': {
        'temperature': 0.5 / 3, 'process_pressure': 0.5 / 3, 'flow_rate': 0.5 / 3,
        'filter_differential_pressure': 0.06, 'inlet_air_humidity': 0.04, 'compressed_air_pressure': 0.02,
    },
    # SEC = Total Energy / Actual Output - a ratio of the two KPIs above, so
    # it inherits both their weight sets in full (Energy's instability
    # drivers + Yield's stability/agitator/secondary drivers), not an
    # independent formula. Shared keys (filter_differential_pressure) sum
    # their weight from both sides, exactly like temperature/pressure/flow do.
    'sec_kwh_per_kg': {
        'temperature': 0.5 / 3 + 0.35 / 3, 'process_pressure': 0.5 / 3 + 0.35 / 3, 'flow_rate': 0.5 / 3 + 0.35 / 3,
        'agitator_rpm': 0.15,
        'filter_differential_pressure': 0.06 + 0.03, 'shaker_vibration_frequency': 0.02,
        'inlet_air_humidity': 0.04, 'compressed_air_pressure': 0.02,
    },
    # OEE = Availability * Performance * Quality. Only Quality traces to a
    # parameter (same weights as Quality Score above) - Availability is
    # duration-only and Performance has no parameter link at all, even in
    # the ground-truth data (see KPI_CONTEXT_NOTES).
    'oee_pct': {
        'temperature': 0.6, 'process_pressure': 0.2, 'flow_rate': 0.2,
        'filter_differential_pressure': 0.03, 'shaker_vibration_frequency': 0.02, 'inlet_air_humidity': 0.02,
    },
}

# Categorical impact label shown to the operator alongside the raw
# deviation_score - High/Medium/Low, not a re-derivation of anything: >=1.0
# means the parameter's own deviation is AT or BEYOND its normal band edge
# (deviation_score's own defined scale - see _parameter_deviation), and
# CONTRIBUTOR_SCORE_THRESHOLD (below) is the same 0.3 bar already used to
# decide whether a parameter counts as a real contributor at all.
IMPACT_HIGH_THRESHOLD = 1.0

# Plain-language context handed to the LLM (and used in the deterministic
# fallback) for the parts of a KPI's formula that CAN'T be traced to a
# specific process parameter - stated honestly instead of the reasoning
# layer inventing a cause for them.
KPI_CONTEXT_NOTES: dict[str, str] = {
    'oee_pct': (
        "OEE's Availability component depends on final batch duration (only known once the batch "
        "completes) and Performance is a modeled input with no direct process-parameter link today - "
        "only the Quality component can be traced to a specific parameter."
    ),
    'total_energy_kwh': (
        "Total Energy also scales with final batch duration - a longer batch (from any fault, not just "
        "the parameters below) burns more energy regardless of which parameter is at fault."
    ),
    'sec_kwh_per_kg': (
        "SEC is Total Energy divided by Actual Output, so it responds to both Energy's instability "
        "drivers and Yield's stability/agitator drivers at once, not an independent cause of its own."
    ),
}

# Below this, a parameter's deviation is treated as too small to call a real
# contributor (matches the CONTRIBUTOR_SCORE_THRESHOLD previously used for
# the flat 12-parameter ranking) - kept as a fallback "weak signal" flag so
# the reasoning layer can say a KPI's deviation likely comes from an
# unattributable part of its formula (see KPI_CONTEXT_NOTES) instead of
# overstating a parameter that barely moved.
CONTRIBUTOR_SCORE_THRESHOLD = 0.3


def _impact_level(deviation_score: float) -> str:
    """Categorical High/Medium/Low label for the parameter-level explanation
    - derived only from deviation_score's own already-defined scale (0 =
    tracking target, ~1 = at the normal band edge, >1 = beyond it) and the
    existing CONTRIBUTOR_SCORE_THRESHOLD bar, not a new judgment call."""
    if deviation_score >= IMPACT_HIGH_THRESHOLD:
        return 'High'
    if deviation_score > CONTRIBUTOR_SCORE_THRESHOLD:
        return 'Medium'
    return 'Low'


def _kpi_contributing_parameters(kpi_key: str, parameter_deviations: dict) -> tuple[list[dict], bool]:
    """Returns (contributors, weak_signal) for this specific KPI's formula -
    ranked by deviation_score * formula_weight (a parameter that deviates a
    lot but carries little weight in this KPI's formula shouldn't outrank
    one that deviates moderately but dominates the formula), restricted to
    only the parameters that actually feed this KPI. weak_signal is True
    when none of those parameters cleared CONTRIBUTOR_SCORE_THRESHOLD - a
    signal to the reasoning layer that the real cause may be one of this
    KPI's unattributable components (see KPI_CONTEXT_NOTES) rather than the
    weak parameter returned as a last-resort fallback. Each candidate also
    carries impact_level (High/Medium/Low) - the parameter-level half of the
    two-level explanation; formula_weight/components below are the
    formula-level half."""
    weights = KPI_PARAMETER_WEIGHTS.get(kpi_key, {})
    candidates = []
    for key, weight in weights.items():
        p = dict(parameter_deviations[key])
        p['formula_weight'] = round(weight, 3)
        p['impact_level'] = _impact_level(p['deviation_score'])
        candidates.append(p)
    candidates.sort(key=lambda p: p['deviation_score'] * p['formula_weight'], reverse=True)
    significant = [p for p in candidates if p['deviation_score'] > CONTRIBUTOR_SCORE_THRESHOLD][:3]
    if significant:
        return significant, False
    return candidates[:1], True


def _clamp01(x: float) -> float:
    return max(0.0, min(1.0, x))


def _clipped_dev(pd_: dict, key: str) -> float:
    """A KPI-formula additive term's deviation score, clipped to [0, 1] -
    same convention generate_synthetic_kpi_data.py's compute_final_kpis uses
    for every one of its clipped terms (agitator_dev_clipped,
    filter_dp_dev_clipped, etc.), so a wildly-deviating parameter can't push
    a KPI further than its coefficient's designed ceiling."""
    return min(1.0, pd_[key]['deviation_score'])


def _stability_frac(pd_: dict) -> float:
    """Live equivalent of generate_synthetic_kpi_data.py's stability_frac -
    equal-weighted average deviation of the 3 parameters that term was ever
    defined over (unchanged by the 12-parameter causal-formula revision -
    the new causal parameters are added as separate terms alongside this,
    never folded into it). Shared by Yield, Total Energy, and SEC below,
    exactly like the real formula chain shares it."""
    scores = [pd_['temperature']['deviation_score'], pd_['process_pressure']['deviation_score'], pd_['flow_rate']['deviation_score']]
    return _clamp01(1.0 - (sum(scores) / len(scores)))


def _assay_stability(pd_: dict) -> float:
    """Live equivalent of generate_synthetic_kpi_data.py's assay_stability -
    Temperature-weighted core (0.6/0.2/0.2, unchanged since before the
    12-parameter causal-formula revision) plus the 3 new causal terms added
    on top (Filter DP/Shaker/Humidity) - exactly mirrors assay_relevant_dev
    in compute_final_kpis, coefficient for coefficient. Shared by Quality
    Score and OEE's Quality sub-component."""
    assay_relevant_dev = (
        0.6 * pd_['temperature']['deviation_score']
        + 0.2 * pd_['process_pressure']['deviation_score']
        + 0.2 * pd_['flow_rate']['deviation_score']
        + 0.03 * _clipped_dev(pd_, 'filter_differential_pressure')
        + 0.02 * _clipped_dev(pd_, 'shaker_vibration_frequency')
        + 0.02 * _clipped_dev(pd_, 'inlet_air_humidity')
    )
    return _clamp01(1.0 - assay_relevant_dev)


def _stability_parameters(pd_: dict) -> list[dict]:
    return [
        {**pd_['temperature'], 'weight_within_component': round(1 / 3, 3)},
        {**pd_['process_pressure'], 'weight_within_component': round(1 / 3, 3)},
        {**pd_['flow_rate'], 'weight_within_component': round(1 / 3, 3)},
    ]


# Weight sets below are the exact compute_final_kpis coefficients for each
# component, renormalized to sum to 1 WITHIN that component only (so
# weight_within_component reads as "this parameter's share of this
# component," not its raw formula coefficient) - a display-only
# normalization, not a new relationship; the underlying KPI math (in
# KPI_PARAMETER_WEIGHTS and the generator) always uses the raw coefficients.
_ASSAY_WEIGHTS = {
    'temperature': 0.6, 'process_pressure': 0.2, 'flow_rate': 0.2,
    'filter_differential_pressure': 0.03, 'shaker_vibration_frequency': 0.02, 'inlet_air_humidity': 0.02,
}
_ENERGY_PENALTY_WEIGHTS = {
    'temperature': 0.5 / 3, 'process_pressure': 0.5 / 3, 'flow_rate': 0.5 / 3,
    'filter_differential_pressure': 0.06, 'inlet_air_humidity': 0.04, 'compressed_air_pressure': 0.02,
}
_YIELD_SECONDARY_WEIGHTS = {'filter_differential_pressure': 0.03, 'shaker_vibration_frequency': 0.02}


def _weighted_parameters(pd_: dict, weights: dict[str, float]) -> list[dict]:
    total = sum(weights.values())
    return [{**pd_[key], 'weight_within_component': round(weight / total, 3)} for key, weight in weights.items()]


def _assay_parameters(pd_: dict) -> list[dict]:
    return _weighted_parameters(pd_, _ASSAY_WEIGHTS)


def _yield_components(pd_: dict) -> list[dict]:
    """Yield's real 3-term formula: yield_loss_frac = 0.35*(1-stability_frac)
    + 0.15*agitator_dev + 0.03*filter_dp_dev + 0.02*shaker_dev.
    contribution_estimate is each term's SHARE of that estimated total loss -
    an explanatory reconstruction run in parallel to the ML prediction using
    the same formula shape, not the model's own attribution (the RF model
    has no built-in decomposition). The 3rd term (Secondary Process Factors)
    was added by the 12-parameter causal-formula revision - see
    KPI_PARAMETER_WEIGHTS."""
    stability_frac = _stability_frac(pd_)
    agitator_dev = _clipped_dev(pd_, 'agitator_rpm')
    filter_dp_dev = _clipped_dev(pd_, 'filter_differential_pressure')
    shaker_dev = _clipped_dev(pd_, 'shaker_vibration_frequency')
    stability_loss = 0.35 * (1 - stability_frac)
    agitator_loss = 0.15 * agitator_dev
    secondary_loss = 0.03 * filter_dp_dev + 0.02 * shaker_dev
    total = stability_loss + agitator_loss + secondary_loss
    def share(x):
        return round(x / total, 3) if total > 1e-9 else 0.0
    return [
        {
            'name': 'Process Stability', 'contribution_estimate': share(stability_loss),
            'parameters': _stability_parameters(pd_), 'note': None,
        },
        {
            'name': 'Agitator Consistency', 'contribution_estimate': share(agitator_loss),
            'parameters': [{**pd_['agitator_rpm'], 'weight_within_component': 1.0}], 'note': None,
        },
        {
            'name': 'Secondary Process Factors', 'contribution_estimate': share(secondary_loss),
            'parameters': _weighted_parameters(pd_, _YIELD_SECONDARY_WEIGHTS), 'note': None,
        },
    ]


def _quality_components(pd_: dict) -> list[dict]:
    """Quality Score/Assay's single-component formula - only one component,
    but the estimated points of assay drift are surfaced explicitly (not
    just 'Temperature deviates'), same span (2x the 5-point spec half-width)
    generate_batch_kpis.py normalizes against. Since the 12-parameter
    causal-formula revision, this one component's parameter list carries 6
    parameters (the original Temp/Pressure/Flow core plus Filter DP/Shaker/
    Humidity) - still one component, because assay_relevant_dev is one
    weighted sum, not several separate additive terms like Yield/Energy."""
    assay_stability = _assay_stability(pd_)
    estimated_assay_drift_points = round(2.0 * (1 - assay_stability) * 5.0, 2)
    return [
        {
            'name': 'Assay Stability (Temperature-weighted, + secondary factors)', 'contribution_estimate': 1.0,
            'parameters': _assay_parameters(pd_),
            'note': f'Estimated assay drift from target: ~{estimated_assay_drift_points} points (spec target 100%).',
        },
    ]


def _energy_components(pd_: dict, elapsed_minutes: int) -> list[dict]:
    """Total Energy's 2-term formula: a stability-driven instability penalty
    (parameter-traceable) plus final-duration extension (not - final
    duration is only known once the batch completes, so this stays an
    honest note with elapsed-vs-nominal context, never a fabricated number).
    Since the 12-parameter causal-formula revision, the Instability Penalty
    term also includes Filter DP/Humidity/Compressed Air (see
    _ENERGY_PENALTY_WEIGHTS) - still one additive term/component, not a
    separate one, exactly like compute_final_kpis's instability_penalty."""
    stability_frac = _stability_frac(pd_)
    filter_dp_dev = _clipped_dev(pd_, 'filter_differential_pressure')
    humidity_dev = _clipped_dev(pd_, 'inlet_air_humidity')
    compressed_air_dev = _clipped_dev(pd_, 'compressed_air_pressure')
    instability_penalty_pct = round(
        (0.5 * (1 - stability_frac) + 0.06 * filter_dp_dev + 0.04 * humidity_dev + 0.02 * compressed_air_dev) * 100, 1
    )
    elapsed_vs_nominal_pct = round(100 * elapsed_minutes / NOMINAL_TOTAL_DURATION, 1)
    return [
        {
            'name': 'Instability Penalty', 'contribution_estimate': None,
            'parameters': _weighted_parameters(pd_, _ENERGY_PENALTY_WEIGHTS),
            'note': f'Estimated energy-rate penalty from instability: +{instability_penalty_pct}%.',
        },
        {
            'name': 'Duration Extension', 'contribution_estimate': None, 'parameters': [],
            'note': (
                f'Final duration is not yet known ({elapsed_minutes} min elapsed so far, {elapsed_vs_nominal_pct}% '
                f'of the {NOMINAL_TOTAL_DURATION}-min nominal batch) - any fault that extends the batch increases '
                f'Energy regardless of which parameter caused it.'
            ),
        },
    ]


def _sec_components(pd_: dict, elapsed_minutes: int) -> list[dict]:
    """SEC = Total Energy / Actual Output - not an independent formula, so
    its components are literally Energy's and Yield's, relabeled to show
    which side of the ratio each belongs to."""
    return (
        [{**c, 'name': f'{c["name"]} (via Energy - numerator)'} for c in _energy_components(pd_, elapsed_minutes)]
        + [{**c, 'name': f'{c["name"]} (via Yield - denominator)'} for c in _yield_components(pd_)]
    )


def _oee_components(pd_: dict, elapsed_minutes: int) -> list[dict]:
    """OEE = Availability * Performance * Quality. Only Quality traces to a
    parameter (same formula as Quality Score) - Availability and Performance
    are stated as genuinely unattributable rather than guessed at."""
    elapsed_vs_nominal_pct = round(100 * elapsed_minutes / NOMINAL_TOTAL_DURATION, 1)
    quality = _quality_components(pd_)[0]
    return [
        {
            'name': 'Availability', 'contribution_estimate': None, 'parameters': [],
            'note': (
                f'Depends on final batch duration, only known once complete ({elapsed_vs_nominal_pct}% of the '
                f'{NOMINAL_TOTAL_DURATION}-min nominal duration elapsed so far).'
            ),
        },
        {
            'name': 'Performance', 'contribution_estimate': None, 'parameters': [],
            'note': 'A modeled input with no direct process-parameter link, even in the underlying training data.',
        },
        {**quality, 'name': 'Quality'},
    ]


KPI_COMPONENT_BUILDERS = {
    'yield_pct': lambda pd_, elapsed_minutes: _yield_components(pd_),
    'quality_score_pct': lambda pd_, elapsed_minutes: _quality_components(pd_),
    'total_energy_kwh': _energy_components,
    'sec_kwh_per_kg': _sec_components,
    'oee_pct': _oee_components,
}


# Rows shown in the small multi-parameter history table - shorter than
# Process Monitoring's own History table (10 min) since this page already
# has a lot of vertical content above/below it.
HISTORY_MINUTES = 5

# Caches the last reasoning generated per (running_batch_id, kpi_key), keyed
# by a cheap fingerprint (status + leading root-cause parameter) -
# regenerated only when that fingerprint actually changes, not on every poll
# and NOT on every small wobble in the predicted number itself. The LLM is
# an explanation engine here, not a value-tracker - the numeric fields
# (predicted_final/golden_final/deviation_pct/confidence) already update on
# every single call regardless of this cache (see the calcs loop below), so
# the operator always sees fresh numbers; only the qualitative explanation/
# recommendation text is held stable until the SITUATION actually changes
# (alert severity, or which parameter is the primary cause) - same
# principle the real Deviation Agent's alert_registry already applies.
_reasoning_cache: dict[tuple[str, str], tuple[tuple, dict]] = {}

# Global ceiling on concurrent Azure reasoning calls across ALL in-flight
# predict_kpis() requests. Each request already fans out up to 5 calls (one per
# cache-missed KPI); without a shared cap, N simultaneous requests x 5 = an
# unbounded burst that trips Azure 429s. This semaphore bounds the total fleet-
# wide; the per-request ThreadPoolExecutor is also capped to it. Overridable
# via env. (429 retry/backoff itself is handled by the Azure client's
# max_retries - see app.live.azure_llm_client.)
_KPI_LLM_MAX_CONCURRENCY = int(os.environ.get('KPI_LLM_MAX_CONCURRENCY', '5'))
_kpi_llm_semaphore = threading.Semaphore(_KPI_LLM_MAX_CONCURRENCY)
# predict_kpis() runs in a worker thread (asyncio.to_thread), and so does the
# continuous-demo cleanup that calls purge_reasoning_cache() - two different
# threads mutating this dict concurrently. Guard every access so a purge's
# `del` can't race a predict's write into "dictionary changed size during
# iteration" or a torn read.
_reasoning_cache_lock = threading.Lock()


def purge_reasoning_cache(running_batch_id: str) -> None:
    """Drops every cached reasoning entry (one per KPI, up to 5) for a batch
    that's being fully removed - called from app.live.service.
    prune_old_demo_batches (and delete_running_batch) alongside registry.
    remove() and the Postgres alert/history cleanup, so this cache doesn't
    grow forever across a long-running continuous demo. Safe to call for a
    batch with no cached entries at all (e.g. one that never had a KPI
    prediction requested)."""
    with _reasoning_cache_lock:
        for key in [k for k in _reasoning_cache if k[0] == running_batch_id]:
            del _reasoning_cache[key]

# Nominal batch length, in minutes - still used below by _evidence_ceiling
# to judge "how much of a batch has actually happened yet" for confidence.
# (The phase-correct baseline formulas that used to live in this section -
# _infer_phase_boundaries, _baseline_value, and friends - were removed: root
# cause now compares against PAR-GOLDEN's own real recorded value at each
# elapsed minute via golden_reference.golden_value_at, which is both simpler
# - no per-batch phase-boundary inference needed - and consistent with the
# rest of this page. See module docstring.)
NOMINAL_PHASE_DURATIONS = {'dispensing': 25, 'dry_mixing': 20, 'wet_massing': 25, 'transfer': 15, 'drying': 270, 'cooling': 30}
NOMINAL_TOTAL_DURATION = sum(NOMINAL_PHASE_DURATIONS.values())  # 385


_model_cache = None
_manifest_cache = None


def _load():
    global _model_cache, _manifest_cache
    if _model_cache is None:
        _manifest_cache = json.loads(MANIFEST_PATH.read_text())
        _model_cache = load_model(MODEL_PATH)
    # golden_reference.golden_final_kpis() has its own cache, and PAR-GOLDEN's
    # batch_kpis row is a fixed reference - fetched via the shared module
    # every call is cheap (cache hit after the first), and keeps this
    # function's return value shaped exactly as callers already expect.
    return _model_cache, _manifest_cache, golden_reference.golden_final_kpis()


def _classify(bad_deviation_pct: float) -> str:
    """bad_deviation_pct is already sign-normalized so positive always means
    'worse than golden', regardless of whether the KPI is higher- or
    lower-is-better - see the LOWER_IS_BETTER flip in predict_kpis below."""
    if bad_deviation_pct >= CRITICAL_THRESHOLD_PCT:
        return 'critical'
    if bad_deviation_pct >= WARNING_THRESHOLD_PCT:
        return 'warning'
    return 'normal'


CONFIDENCE_RANK = {'Low': 0, 'Medium': 1, 'High': 2}

# Below this fraction of a nominal batch's duration, even a batch that IS
# going to drift may not have reached its own randomized onset yet (see
# generate_synthetic_kpi_data.py's _sample_onset) - rows this early look
# statistically similar whether or not a fault is coming, so the Random
# Forest's own trees can agree tightly on a value that's really just "the
# population's usual outcome," not a real read on THIS batch. That
# agreement is genuine, but it isn't the same thing as being right about
# this specific batch - see _evidence_ceiling below.
EARLY_BATCH_FRACTION = 0.25
# Above this fraction, most batches' fault onsets (if any) should already
# have shown up in the trailing window - full tree-agreement-based
# confidence is allowed from here on.
MID_BATCH_FRACTION = 0.55


def _evidence_ceiling(elapsed_minutes: int) -> str:
    """Caps how much confidence is honest to claim based on how much of a
    nominal batch has actually elapsed, independent of the model's own tree
    agreement. This is what stops an early-batch prediction from reading as
    'High confidence' just because the trees happen to agree - see
    EARLY_BATCH_FRACTION/MID_BATCH_FRACTION."""
    fraction = elapsed_minutes / NOMINAL_TOTAL_DURATION
    if fraction < EARLY_BATCH_FRACTION:
        return 'Low'
    if fraction < MID_BATCH_FRACTION:
        return 'Medium'
    return 'High'


def _confidence_reason(tree_confidence: str, ceiling: str) -> str:
    """Plain-language explanation for WHY confidence landed where it did -
    shown to the operator alongside the High/Medium/Low badge, not just the
    badge alone. Deliberately distinguishes two different situations that
    both look like "low confidence" but call for different operator
    reactions: not enough of the batch has happened yet (time-limited -
    simply wait, it will resolve), vs. the model's own estimate still
    disagrees with itself even with plenty of history observed (this batch
    may just be a genuinely harder call, e.g. a mild/ambiguous fault) -
    waiting longer won't necessarily help that second case."""
    if ceiling == 'Low':
        return 'Batch just started - too early to trust this yet'
    if tree_confidence == 'Low':
        return 'The outcome is still genuinely unclear right now'
    if ceiling == 'Medium':
        return 'Batch is partway through - prediction may still change'
    if tree_confidence == 'Medium':
        return "Enough time has passed, but the prediction hasn't fully settled yet"
    return 'Batch is far enough along - prediction is reliable'


def _confidence_from_ci(ci_low: float, ci_high: float, golden: float, elapsed_minutes: int) -> tuple[str, str]:
    """Combines the model's own tree-spread agreement (how tightly the
    forest's individual trees agree on a value) with how much of the batch
    has actually been observed (_evidence_ceiling) - takes whichever is MORE
    conservative (lower). A prediction can only read as confident once both
    the model agrees AND enough of the batch has actually happened to
    justify that agreement, not just one or the other. Returns (level,
    reason) - the plain-language reason is what actually makes this
    meaningful to an operator, not just the level on its own."""
    if not golden:
        return 'Low', 'Batch just started - too early to trust this yet'
    ratio = abs(ci_high - ci_low) / abs(golden)
    if ratio < 0.05:
        tree_confidence = 'High'
    elif ratio < 0.15:
        tree_confidence = 'Medium'
    else:
        tree_confidence = 'Low'

    ceiling = _evidence_ceiling(elapsed_minutes)
    level = tree_confidence if CONFIDENCE_RANK[tree_confidence] <= CONFIDENCE_RANK[ceiling] else ceiling
    return level, _confidence_reason(tree_confidence, ceiling)


def _band_half_width(key: str) -> float:
    cfg = live_config.get_parameter_config()[key]
    return (cfg['upper_limit'] - cfg['lower_limit']) / 2


def _residual_stats(readings: list, key: str) -> tuple[float, float]:
    """Mean and (population) std of the RESIDUAL (actual minus PAR-GOLDEN's
    own real recorded value, evaluated AT EACH reading's own elapsed minute -
    not a single "now" or window-average baseline) across the given
    readings. This must be computed pointwise, not via mean_30/std_30 (which
    describe the RAW value's own spread): during a fast, entirely normal
    transition (e.g. Flow Rate ramping 0 -> 48.5 over ~7 minutes), the raw
    value's std over a 30-minute window is naturally huge simply because the
    EXPECTED value itself sweeps through a wide range - that's not
    instability, and feeding it into the deviation score conflated the two,
    producing a large false score throughout every transition even when the
    batch was tracking PAR-GOLDEN's own curve perfectly. Computing the
    residual at each point first removes that sweep entirely, leaving only
    real deviation from expected."""
    residuals = []
    for r in readings:
        baseline_t = golden_reference.golden_value_at(key, r.elapsed_minutes)
        residuals.append(getattr(r, key) - baseline_t)
    arr = np.array(residuals)
    return float(arr.mean()), float(arr.std())


def _parameter_deviation(readings: list, key: str, elapsed_minutes: int) -> dict:
    latest = readings[-1]
    baseline_now = golden_reference.golden_value_at(key, elapsed_minutes)
    half_width = _band_half_width(key)
    current = getattr(latest, key)

    residual_mean, residual_std = _residual_stats(readings, key)
    # Normalized deviation from the phase-correct baseline (0 = tracking it
    # exactly, ~1 = at the edge of the normal band, >1 = beyond it) - factors
    # in both how far off the average is and how unstable/jumpy the RESIDUAL
    # itself has been (not the raw value's own spread - see _residual_stats).
    deviation_score = abs(residual_mean) / half_width + 0.4 * (residual_std / half_width)
    direction = 'up' if current > baseline_now else ('down' if current < baseline_now else 'stable')
    return {
        'key': key,
        'label': PARAMETER_LABELS[key],
        'unit': PARAMETER_UNITS[key],
        'current': round(current, 2),
        'golden': round(baseline_now, 2),
        'deviation': round(current - baseline_now, 2),
        'direction': direction,
        'deviation_score': round(deviation_score, 3),
    }


def predict_kpis(running_batch_id: str, elapsed_minutes: int, plant: str) -> dict | None:
    """Returns a dict shaped for KpiPredictionResponse, or None if the batch
    doesn't have 30+ minutes of history yet (same "no fabricated placeholder
    forecast" rule the parameter agent's own prediction follows - this input
    gate is about the feature window, unrelated to the end-of-batch
    reframing, so it's unchanged)."""
    feature_row = compute_live_feature_row(running_batch_id)
    if feature_row is None:
        return None

    model, manifest, golden = _load()
    # dtype=float32 matches what the forest's own predict() would cast to -
    # required since check_input=False below skips that per-tree.
    x = np.array([[feature_row[c] for c in manifest['feature_columns']]], dtype=np.float32)
    tree_preds = np.stack([tree.predict(x, check_input=False) for tree in model.estimators_])[:, 0, :]
    point_pred = tree_preds.mean(axis=0)
    ci_low = np.percentile(tree_preds, 5, axis=0)
    ci_high = np.percentile(tree_preds, 95, axis=0)

    recent_readings = get_recent_readings(running_batch_id, 30)

    parameter_deviations = {
        key: _parameter_deviation(recent_readings, key, elapsed_minutes) for key in live_config.PARAMETER_KEYS
    }

    # Pass 1: all deterministic calculations (fast, no network calls) for
    # every KPI, and figure out which ones actually need a fresh reasoning
    # call vs. which can reuse a cached one.
    current_ai_mode = ai_mode.get_mode()
    calcs = []
    for i, target_col in enumerate(manifest['target_columns']):
        kpi_key = target_col.replace('_final', '')
        predicted = float(point_pred[i])
        golden_value = golden.get(target_col, predicted)
        raw_deviation_pct = ((predicted - golden_value) / golden_value * 100) if golden_value else 0.0
        bad_deviation_pct = raw_deviation_pct if LOWER_IS_BETTER[kpi_key] else -raw_deviation_pct
        status = _classify(bad_deviation_pct)
        confidence, confidence_reason = _confidence_from_ci(float(ci_low[i]), float(ci_high[i]), golden_value, elapsed_minutes)
        # KPI-specific now (see KPI_PARAMETER_WEIGHTS) - only parameters that
        # actually feed this KPI's real formula can appear here, ranked by
        # deviation weighted by how much they actually matter to it, not a
        # single generic top-3-of-12 list reused for every KPI.
        top_contributors, weak_signal = _kpi_contributing_parameters(kpi_key, parameter_deviations)
        # The full formula chain (KPI -> component -> its parameters) for
        # this KPI - a deeper, nested version of top_contributors above, one
        # level down into the actual intermediate values (stability_frac,
        # assay_stability, etc.) each KPI's real formula computes. See
        # KPI_COMPONENT_BUILDERS.
        components = KPI_COMPONENT_BUILDERS[kpi_key](parameter_deviations, elapsed_minutes)

        # Deliberately does NOT include the predicted value - the LLM is an
        # explanation engine, not something that should re-run every time the
        # number wobbles slightly tick to tick (that number keeps updating in
        # the UI regardless, from predicted/golden_value above - only the
        # cached reasoning TEXT is held stable). A fresh reasoning call only
        # fires when the situation itself changes: alert severity (status)
        # or the primary contributing parameter. Also includes the current
        # AI mode so flipping the Static/Agent LLM toggle always forces a
        # fresh reasoning attempt, even if nothing else changed - otherwise a
        # cached Static-mode result could keep being served after switching
        # to Agent LLM mode.
        fingerprint = (current_ai_mode, status, top_contributors[0]['key'] if top_contributors else None, weak_signal)
        cache_key = (running_batch_id, kpi_key)
        with _reasoning_cache_lock:
            cached = _reasoning_cache.get(cache_key)

        calcs.append({
            'kpi_key': kpi_key, 'predicted': predicted, 'golden_value': golden_value,
            'raw_deviation_pct': raw_deviation_pct, 'status': status, 'confidence': confidence,
            'confidence_reason': confidence_reason,
            'top_contributors': top_contributors, 'weak_signal': weak_signal, 'components': components,
            'fingerprint': fingerprint, 'cache_key': cache_key,
            'reasoning': cached[1] if (cached is not None and cached[0] == fingerprint) else None,
        })

    # Pass 2: only the cache misses need a real reasoning call - run those
    # CONCURRENTLY (a thread per KPI, up to 5), not one after another. In
    # Agent LLM mode each call is a real Azure OpenAI request; running them
    # sequentially meant total latency was ~5x a single call's latency (once
    # observed at ~37s for 5 KPIs) - concurrently, it's ~1x. Static mode calls
    # are already near-instant so this doesn't matter there, but costs
    # nothing either way.
    to_compute = [c for c in calcs if c['reasoning'] is None]
    if to_compute:
        def _reason_for(calc):
            # Hold a global slot for the duration of the Azure call so total
            # in-flight reasoning stays under _KPI_LLM_MAX_CONCURRENCY across
            # every concurrent predict_kpis() request, not just within one.
            with _kpi_llm_semaphore:
                return kpi_llm_agent.generate_kpi_reasoning({
                    'running_batch_id': running_batch_id,
                    'plant': plant,
                    'elapsed_minutes': elapsed_minutes,
                    'kpi_label': KPI_LABELS[calc['kpi_key']],
                    'unit': KPI_UNITS[calc['kpi_key']],
                    'predicted': calc['predicted'],
                    'golden': calc['golden_value'],
                    'deviation_pct': calc['raw_deviation_pct'],
                    'status': calc['status'],
                    'confidence': calc['confidence'],
                    'contributing_parameters': calc['top_contributors'],
                    'weak_signal': calc['weak_signal'],
                    'kpi_formula_note': KPI_CONTEXT_NOTES.get(calc['kpi_key']),
                    'components': calc['components'],
                })

        with concurrent.futures.ThreadPoolExecutor(
            max_workers=min(len(to_compute), _KPI_LLM_MAX_CONCURRENCY)
        ) as executor:
            fresh_reasonings = list(executor.map(_reason_for, to_compute))
        for calc, reasoning in zip(to_compute, fresh_reasonings):
            calc['reasoning'] = reasoning
            with _reasoning_cache_lock:
                _reasoning_cache[calc['cache_key']] = (calc['fingerprint'], reasoning)

    kpis = [
        {
            # --- Model-predicted KPI: the ML model's own output, untouched by the reasoning layer ---
            'key': c['kpi_key'],
            'label': KPI_LABELS[c['kpi_key']],
            'unit': KPI_UNITS[c['kpi_key']],
            'predicted_final': round(c['predicted'], 3),
            'golden_final': round(c['golden_value'], 3),
            'deviation_pct': round(c['raw_deviation_pct'], 2),
            'status': c['status'],
            'confidence': c['confidence'],
            'confidence_reason': c['confidence_reason'],
            # --- Observed parameter deviation (level 1 - "what is deviating"): raw
            # sensor readings vs Golden, ranked by real formula weight, with a
            # plain High/Medium/Low impact_level - computed here, never by the LLM ---
            'contributing_parameters': c['top_contributors'],
            'weak_signal': c['weak_signal'],
            # --- Formula-derived KPI components (level 2 - "how that deviation
            # turns into this KPI"): the approved formula's own component chain,
            # computed here from KPI_PARAMETER_WEIGHTS/KPI_COMPONENT_BUILDERS -
            # the LLM/Static reasoning below explains this, never recomputes it ---
            'formula_components': c['components'],
            'kpi_formula_note': KPI_CONTEXT_NOTES.get(c['kpi_key']),
            # --- AI interpretation/recommendation (level 3): the reasoning layer's
            # OWN text, synthesized from the 3 sections above - see
            # app.live.kpi_llm_agent for the static-fallback/Azure OpenAI split ---
            'kpi_summary': c['reasoning']['kpi_summary'],
            'deviation_explanation': c['reasoning']['deviation_explanation'],
            'urgency': c['reasoning']['urgency'],
            'recommended_action': c['reasoning']['recommended_action'],
            'operational_impact': c['reasoning']['operational_impact'],
            'reasoning_source': c['reasoning']['reasoning_source'],
        }
        for c in calcs
    ]

    # Newest-first, last HISTORY_MINUTES readings - all 12 process parameters,
    # not just whichever 1-3 are flagged as top contributors above. Same
    # convention as Process Monitoring's own History table.
    history = [
        {
            'elapsed_minutes': r.elapsed_minutes,
            'temperature': r.temperature,
            'process_pressure': r.process_pressure,
            'flow_rate': r.flow_rate,
            'agitator_rpm': r.agitator_rpm,
            'inlet_air_humidity': r.inlet_air_humidity,
            'exhaust_air_temp': r.exhaust_air_temp,
            'filter_differential_pressure': r.filter_differential_pressure,
            'shaker_vibration_frequency': r.shaker_vibration_frequency,
            'product_bed_temp': r.product_bed_temp,
            'chamber_differential_pressure': r.chamber_differential_pressure,
            'ahu_damper_position': r.ahu_damper_position,
            'compressed_air_pressure': r.compressed_air_pressure,
        }
        for r in reversed(recent_readings[-HISTORY_MINUTES:])
    ]

    return {
        'running_batch_id': running_batch_id,
        'elapsed_minutes': elapsed_minutes,
        'kpis': kpis,
        'history': history,
    }
