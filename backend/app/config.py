import os
from datetime import datetime, timedelta, date
from pathlib import Path

import joblib

BACKEND_ROOT = Path(__file__).resolve().parents[1]
DATA_DIR = BACKEND_ROOT / 'data'
MODEL_DIR = BACKEND_ROOT / 'models'

# AUTHORITATIVE: the 12-parameter model is the single source of truth for the
# deviation model (scripts/train-model/train_random_forest_12param.py). The
# original 4-parameter paracetamol_random_forest.joblib/manifest are DEPRECATED
# and unused - nothing in the live app references them. Do not add new 4-param
# code paths; retrain/extend only the 12-param pipeline.
MODEL_PATH = MODEL_DIR / 'paracetamol_random_forest_12param.joblib'
MANIFEST_PATH = MODEL_DIR / 'paracetamol_random_forest_12param_manifest.json'
# Postgres table AppState.load() reads for test_batch_ids (see app/state.py) -
# the 12-param counterpart of the old training_dataset table, same train/val/
# test split per batch.
TRAINING_DATASET_TABLE_NAME = 'training_dataset_12param'

# Single source of truth for the synthetic-KPI data generation revision tag,
# imported by BOTH the generator (scripts/generate-synthetic-kpi-data) and the
# trainer (scripts/train-synthetic-kpi-model), so the model manifest's recorded
# provenance can never drift from the data that actually produced it (it used
# to be hand-copied in both scripts and had already gone stale in one place).
SYNTHETIC_KPI_GENERATION_METHOD_VERSION = 'v7-12param-causal8-noisefloor'

# Single default for the Azure OpenAI API version, imported by both LLM clients
# (app.live.azure_llm_client and app.copilot.llm_agent) so the two can't drift
# to different hardcoded defaults. Overridden at runtime by AZURE_OPENAI_API_VERSION.
AZURE_OPENAI_API_VERSION_DEFAULT = '2024-08-01-preview'

# Single source of truth for the (currently single) plant/product identity,
# imported by the offline generator + trainer scripts instead of each
# hardcoding the strings. PLANT mirrors app.live.config.PLANTS[0].
PLANT = 'Hyderabad Plant'
PRODUCT = 'Paracetamol 500mg'
BATCHES_CSV = DATA_DIR / 'paracetamol_batches.csv'
TIMESERIES_CSV = DATA_DIR / 'paracetamol_batch_timeseries.csv'
TRAINING_DATASET_CSV = DATA_DIR / 'paracetamol_training_dataset.csv'
PARAMETER_CONFIG_CSV = DATA_DIR / 'paracetamol_parameter_config.csv'
GOLDEN_ENVELOPE_CSV = DATA_DIR / 'paracetamol_golden_envelope.csv'
FAULT_SIGNATURES_PATH = DATA_DIR / 'paracetamol_fault_signatures.json'
BATCH_KPIS_CSV = DATA_DIR / 'paracetamol_batch_kpis.csv'
BATCH_KPIS_MANIFEST_PATH = DATA_DIR / 'paracetamol_batch_kpis_manifest.json'

LOOKBACK_MINUTES = 30
HORIZON_MINUTES = 30

# Same restriction validated in the deviation-detection analysis: the golden
# operating band only applies once the process has clearly settled into
# steady-state drying, and only until the end-of-drying ramp-down begins.
# Reused here deliberately, not re-derived - this is the fix for the exact
# "100% of batches falsely flagged" bug found earlier, and the API must not
# reintroduce it by allowing predictions outside this window.
DRYING_WINDOW_START_MINUTES = 150
DRYING_WINDOW_END_BUFFER_MINUTES = 40

WARNING_MARGIN_FRACTION = 0.15

# Allowed browser origins for credentialed CORS. Read from the CORS_ORIGINS
# env var (comma-separated) so a staging/prod origin can be added without a
# code change; defaults to the local Vite dev URLs. NEVER set this to '*' -
# allow_credentials=True + wildcard is an invalid, unsafe combination.
CORS_ORIGINS = [
    o.strip() for o in os.environ.get(
        'CORS_ORIGINS', 'http://localhost:5173,http://127.0.0.1:5173'
    ).split(',') if o.strip()
]

# Left as the original 3 deliberately - which parameters count toward
# "in-spec drying" stability scoring (history_writer.py/generate_batch_kpis.py)
# is a product decision, not something the 8 new parameters automatically
# join just by existing.
DRYING_PARAMETER_KEYS = ('temperature', 'process_pressure', 'flow_rate')
ALL_PARAMETER_KEYS = (
    'temperature', 'process_pressure', 'flow_rate', 'agitator_rpm',
    'inlet_air_humidity', 'exhaust_air_temp', 'filter_differential_pressure',
    'shaker_vibration_frequency', 'product_bed_temp', 'chamber_differential_pressure',
    'ahu_damper_position', 'compressed_air_pressure',
)

PARAMETER_CONFIG_NAMES = {
    'temperature': 'Temperature',
    'process_pressure': 'Process Pressure',
    'flow_rate': 'Flow Rate',
    'agitator_rpm': 'Agitator RPM',
    'inlet_air_humidity': 'Inlet Air Humidity',
    'exhaust_air_temp': 'Exhaust Air Temperature',
    'filter_differential_pressure': 'Filter Differential Pressure',
    'shaker_vibration_frequency': 'Shaker Vibration Frequency',
    'product_bed_temp': 'Product Bed Temperature',
    'chamber_differential_pressure': 'Chamber Differential Pressure',
    'ahu_damper_position': 'AHU Damper Position',
    'compressed_air_pressure': 'Compressed Air Pressure',
}
# Same mapping, used for two different purposes: PARAMETER_CONFIG_NAMES looks
# up rows in the `parameters` Postgres table (indexed by this display name);
# PARAMETER_LABELS is the human-readable label sent to the frontend.
PARAMETER_LABELS = PARAMETER_CONFIG_NAMES
PARAMETER_UNITS = {
    'temperature': '°C',
    'process_pressure': 'bar',
    'flow_rate': 'L/min',
    'agitator_rpm': 'RPM',
    'inlet_air_humidity': '%RH',
    'exhaust_air_temp': '°C',
    'filter_differential_pressure': 'mbar',
    'shaker_vibration_frequency': 'Hz',
    'product_bed_temp': '°C',
    'chamber_differential_pressure': 'mbar',
    'ahu_damper_position': '%',
    'compressed_air_pressure': 'bar',
}

# Plant-manager KPI aggregation: shift/day/month rollups over historical
# batches (data_service.get_plant_period_kpis). Two fixed 12-hour shifts; a
# batch is attributed to a shift/day/month bucket solely by its
# batch_start_datetime - never split, even if batch_duration_minutes runs
# past a boundary. Hour boundaries below are in the PLANT's local time
# (IST) - batch_start_datetime is stored/parsed as UTC (real for live
# batches via datetime.now(timezone.utc)) and must be shifted by
# PLANT_TIMEZONE_UTC_OFFSET_MINUTES before these hour checks are applied,
# or "Current Shift" drifts against the plant's actual wall clock.
DAY_SHIFT_START_HOUR = 6     # 06:00 IST - Day Shift starts
NIGHT_SHIFT_START_HOUR = 18  # 18:00 IST - Night Shift starts, crosses midnight
DAY_SHIFT_LABEL = 'Day Shift'
NIGHT_SHIFT_LABEL = 'Night Shift'
PLANT_PERIOD_GROUP_BY_VALUES = ('shift', 'day', 'month')

# Hyderabad Plant runs on IST (UTC+5:30) - applied only to the shift/day/
# month bucketing math (get_plant_period_kpis/_current_bucket below);
# batch_start_datetime itself stays stored as real UTC (a timestamptz
# column), only the bucketing conversion happens at read time.
PLANT_TIMEZONE_UTC_OFFSET_MINUTES = 330


def load_model(path):
    """Loads a trained RandomForest (app.state's live model, app.live.
    kpi_prediction_agent's own) and pins it to a single thread.

    Both were trained with n_jobs=-1 (tuned for build-time parallelism), but
    this container has far fewer cores available at inference time. The
    exact mechanism by which that oversubscription produces scikit-learn's
    own internal `sklearn.utils.parallel` UserWarning isn't fully pinned
    down - reading the installed sklearn source and reproducing locally
    didn't confirm the warning is actually n_jobs-dependent - but n_jobs=1 is
    kept regardless because it measurably speeds up prediction here (no
    thread-pool dispatch overhead for a single-row predict), and
    app.logging_filters.suppress_sklearn_parallel_warning() is what actually
    guarantees the warning stops flooding Log Analytics, independent of this.
    set_params() is used instead of a raw `model.n_jobs = 1` attribute write
    so the value is validated the way scikit-learn's own API expects.
    """
    model = joblib.load(path)
    model.set_params(n_jobs=1)
    return model


def plant_local_date(moment: datetime) -> date:
    """Shifts a UTC instant to the plant's local (IST) wall clock and
    returns its calendar date - the single source of truth for "what day is
    it at the plant" so every UTC-vs-IST day-boundary decision (daily-
    permanent-batch tagging, demo-batch retention, the manual daily batch
    cap) agrees with the plant-local bucketing get_plant_period_kpis already
    uses, instead of drifting against it by PLANT_TIMEZONE_UTC_OFFSET_MINUTES."""
    return (moment + timedelta(minutes=PLANT_TIMEZONE_UTC_OFFSET_MINUTES)).date()
