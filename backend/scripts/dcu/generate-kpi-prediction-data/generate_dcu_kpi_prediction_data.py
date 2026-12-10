"""Generates synthetic training data for the KPI Prediction model (final-
cycle outcome forecast - Coke Yield, Drum Cycle Time, Drum Utilization,
Furnace Efficiency, and the two lab values behind Coke Quality) by driving
app.dcu.simulator standalone - same technique as generate-parameter-
prediction-data's own generator, and the same completion-math formulas
already ported into generate-golden-cycle's generator (reused here exactly,
not re-derived). Writes to dcu_kpi_prediction_training_dataset only - never
touches dcu_fault_training_dataset, dcu_parameter_prediction_training_dataset,
dcu_drum_cycles, dcu_telemetry, or any live/operational table.

Each run simulates one full drum cycle (furnace/fractionator ticking in
lockstep, same simplification generate_dcu_parameter_prediction_data.py
already makes), mixing fault conditions in roughly live proportions
(config.DRUM_FAULT_WEIGHTS) - again, realistic trajectories matter here, not
label purity. At every SAMPLE_INTERVAL_MINUTES (after the first
ROLLING_WINDOW_MINUTES), builds a feature row from the trailing window via
app.dcu.ml_features - the SAME function used for live inference - and labels
it with THIS SAME run's own final outcome (always known, since the full run
already exists in memory by generation time).

Safe to re-run (clears its own rows first).

Run from the repo root:
    backend/.venv/bin/python backend/scripts/dcu/generate-kpi-prediction-data/generate_dcu_kpi_prediction_data.py
"""
import random
import sys
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parents[3]))

import psycopg2.extras  # noqa: E402

from app.db import connection  # noqa: E402
from app.dcu import config, ml_features  # noqa: E402
from app.dcu.simulator import DrumCycleSimulator, FractionatorSimulator, FurnaceSimulator  # noqa: E402

NUM_RUNS = 220
SAMPLE_INTERVAL_MINUTES = 30
TRAIN_FRACTION, VAL_FRACTION = 0.7, 0.15  # remaining ~0.15 goes to test

FEATURE_COLUMNS = ml_features.feature_columns()
TARGET_COLUMNS = (
    'coke_yield_pct_final', 'drum_cycle_time_hours_final', 'drum_utilization_pct_final',
    'furnace_efficiency_pct_final', 'sulphur_pct_final', 'vcm_pct_final',
)
ALL_COLUMNS = FEATURE_COLUMNS + list(TARGET_COLUMNS)


def _pick_run_fault() -> str:
    modes = list(config.DRUM_FAULT_WEIGHTS.keys())
    weights = list(config.DRUM_FAULT_WEIGHTS.values())
    return random.choices(modes, weights=weights, k=1)[0]


def _simulate_run(run_id: str, seed: int) -> list[dict]:
    """Pass 1: simulate the whole cycle, reusing registry.persist_completed_
    cycle's exact mass-balance/lab-result formulas (not re-derived) to get
    this run's own final outcome. Pass 2: sample rolling-window feature rows
    at various points through the cycle, each labeled with that SAME final
    outcome - this is what lets the model learn 'from this much history, how
    does the cycle usually turn out', at every amount of elapsed history."""
    fault_label = _pick_run_fault()
    furnace = FurnaceSimulator(seed=seed)
    fractionator = FractionatorSimulator(seed=seed + 1)
    drum = DrumCycleSimulator('DRUM-A', 1, seed=seed + 2, fault_label=fault_label)
    target = drum.target_duration_minutes()

    readings_by_minute: dict[int, dict[str, float]] = {}
    phase_by_minute: dict[int, str] = {}
    accum = {'feed_tons': 0.0, 'ccr_sum': 0.0, 'sulphur_sum': 0.0, 'sample_count': 0}
    furnace_eff_samples: list[float] = []
    filling_start, filling_end = None, None

    for t in range(0, target + 1):
        furnace_vals = furnace.reading_at(t)
        fractionator_vals = fractionator.reading_at(t)
        drum_vals = drum.reading_at(t)
        readings_by_minute[t] = {**furnace_vals, **fractionator_vals, **drum_vals}
        phase = drum.phase_at(t)
        phase_by_minute[t] = phase

        if phase == 'filling':
            if filling_start is None:
                filling_start = t
            filling_end = t
            accum['feed_tons'] += furnace_vals['furnace_feed_flow_rate'] / 60.0
            accum['ccr_sum'] += furnace_vals['feed_ccr']
            accum['sulphur_sum'] += furnace_vals['feed_sulphur_content']
            accum['sample_count'] += 1

            feed_kg_per_h = furnace_vals['furnace_feed_flow_rate'] * 1000.0
            delta_t = furnace_vals['furnace_outlet_temp'] - furnace_vals['furnace_inlet_temp']
            heat_absorbed_kj_per_h = feed_kg_per_h * config.FEED_SPECIFIC_HEAT_KJ_PER_KG_C * delta_t
            heat_supplied_kj_per_h = furnace_vals['fuel_gas_flow_rate'] * config.FUEL_HEATING_VALUE_KJ_PER_NM3
            if heat_supplied_kj_per_h > 0:
                furnace_eff_samples.append(min(100.0, max(0.0, heat_absorbed_kj_per_h / heat_supplied_kj_per_h * 100.0)))

    # --- Same mass-balance + lab-result formulas as registry.persist_completed_cycle ---
    sample_count = max(1, accum['sample_count'])
    avg_ccr = accum['ccr_sum'] / sample_count
    avg_sulphur = accum['sulphur_sum'] / sample_count
    yield_fraction = max(
        0.10, min(0.35, config.BASE_YIELD_FRACTION + config.YIELD_FRACTION_PER_CCR_UNIT * (avg_ccr - config.FEED_CCR_BASELINE)),
    )
    fresh_feed_processed_tons = round(accum['feed_tons'], 2)
    coke_produced_tons = round(fresh_feed_processed_tons * yield_fraction, 2)

    rng = random.Random(hash(run_id) & 0xFFFFFFFF)
    sulphur_pct = round(max(0.1, avg_sulphur * 1.1 + rng.gauss(0, 0.3)), 2)
    vcm_pct = round(max(1.0, 9.0 + (avg_ccr - config.FEED_CCR_BASELINE) * 0.4 + rng.gauss(0, 1.0)), 2)

    coke_yield_pct_final = round(coke_produced_tons / fresh_feed_processed_tons * 100.0, 2) if fresh_feed_processed_tons else 0.0
    drum_utilization_pct_final = round(((filling_end - filling_start + 1) / target) * 100.0, 2) if filling_start is not None else 0.0
    furnace_efficiency_pct_final = round(sum(furnace_eff_samples) / len(furnace_eff_samples), 2) if furnace_eff_samples else 0.0
    targets = {
        'coke_yield_pct_final': coke_yield_pct_final,
        'drum_cycle_time_hours_final': round(target / 60.0, 2),
        'drum_utilization_pct_final': drum_utilization_pct_final,
        'furnace_efficiency_pct_final': furnace_efficiency_pct_final,
        'sulphur_pct_final': sulphur_pct,
        'vcm_pct_final': vcm_pct,
    }

    window = ml_features.ROLLING_WINDOW_MINUTES
    rows: list[dict] = []
    for t in range(0, target + 1):
        if t % SAMPLE_INTERVAL_MINUTES != 0:
            continue
        window_start = max(0, t - window + 1)
        history = {
            key: [readings_by_minute[tt][key] for tt in range(window_start, t + 1)]
            for key in config.ALL_PARAMETER_KEYS
        }
        feature_row = ml_features.build_feature_row(history, elapsed_minutes=t, phase=phase_by_minute[t])
        if feature_row is None:
            continue
        row = {**feature_row, **targets, 'source_run_id': run_id}
        rows.append(row)
    return rows


def main() -> None:
    rng = random.Random(23)
    all_rows: list[dict] = []
    run_ids: list[str] = []

    for i in range(NUM_RUNS):
        run_id = f'kpi-pred-{i:04d}'
        seed = hash(('dcu-kpi-prediction', run_id)) & 0xFFFFFFFF
        rows = _simulate_run(run_id, seed)
        all_rows.extend(rows)
        run_ids.append(run_id)
        if (i + 1) % 20 == 0 or i == NUM_RUNS - 1:
            print(f'  simulated {i + 1}/{NUM_RUNS} runs, {len(all_rows)} rows so far')

    shuffled = list(run_ids)
    rng.shuffle(shuffled)
    n_train = int(len(shuffled) * TRAIN_FRACTION)
    n_val = int(len(shuffled) * VAL_FRACTION)
    run_split: dict[str, str] = {}
    for run_id in shuffled[:n_train]:
        run_split[run_id] = 'train'
    for run_id in shuffled[n_train:n_train + n_val]:
        run_split[run_id] = 'val'
    for run_id in shuffled[n_train + n_val:]:
        run_split[run_id] = 'test'

    print(f'\nGenerated {len(all_rows)} rows across {len(run_ids)} runs.')

    with connection() as conn, conn.cursor() as cur:
        cur.execute('DELETE FROM dcu_kpi_prediction_training_dataset')
        psycopg2.extras.execute_values(
            cur,
            f'INSERT INTO dcu_kpi_prediction_training_dataset (source_run_id, split, {", ".join(ALL_COLUMNS)}) VALUES %s',
            [
                (row['source_run_id'], run_split[row['source_run_id']], *(row[col] for col in ALL_COLUMNS))
                for row in all_rows
            ],
        )
        conn.commit()
    print(f'Wrote {len(all_rows)} rows to dcu_kpi_prediction_training_dataset.')


if __name__ == '__main__':
    main()
