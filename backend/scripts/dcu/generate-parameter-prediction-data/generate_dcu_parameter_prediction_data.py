"""Generates synthetic training data for the Parameter Prediction model (30-
min-ahead forecast of all 12 DCU process parameters) by driving app.dcu.
simulator standalone - same technique as generate-fault-training-data's own
generator, and the same completion-independent style as generate-golden-
cycle's generator. Writes to dcu_parameter_prediction_training_dataset only -
never touches dcu_fault_training_dataset, dcu_drum_cycles, dcu_telemetry, or
any live/operational table.

Unlike the fault-classifier generator (one clean forced label per run, for
unambiguous labels), each run here mixes fault conditions in roughly the
same proportions as the live demo (config.DRUM_FAULT_WEIGHTS) - this model
only needs realistic parameter trajectories to learn from, not label purity,
so a natural mix is more representative of what it'll see live.

Each run simulates one full drum cycle, with its unit's furnace/fractionator
ticking in lockstep (same simplification the fault-classifier generator
already makes: one furnace "attached" to one drum for the run, not the live
system's one-furnace-feeds-two-drums reality). At every
SAMPLE_INTERVAL_MINUTES, builds a feature row from the trailing
ROLLING_WINDOW_MINUTES of history (via app.dcu.ml_features - the exact same
function used for live inference) and labels it with this same run's own
value 30 minutes later - always available here since the data is synthetic
and the whole run already exists in memory, not real future data.

Safe to re-run (clears its own rows first).

Run from the repo root:
    backend/.venv/bin/python backend/scripts/dcu/generate-parameter-prediction-data/generate_dcu_parameter_prediction_data.py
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
TARGET_COLUMNS = ml_features.target_columns()
ALL_COLUMNS = FEATURE_COLUMNS + TARGET_COLUMNS


def _pick_run_fault() -> str:
    modes = list(config.DRUM_FAULT_WEIGHTS.keys())
    weights = list(config.DRUM_FAULT_WEIGHTS.values())
    return random.choices(modes, weights=weights, k=1)[0]


def _simulate_run(run_id: str, seed: int) -> list[dict]:
    """Two passes, deliberately: pass 1 simulates the WHOLE cycle first and
    keeps every minute's reading; pass 2 samples every SAMPLE_INTERVAL_MINUTES
    and builds a rolling-window feature row + looks up the SAME run's own
    reading 30 minutes later as the label. Doing this in one forward pass
    would require looking up t+30 before the loop had actually simulated
    that far yet - this two-pass split is what avoids that."""
    fault_label = _pick_run_fault()
    furnace = FurnaceSimulator(seed=seed)
    fractionator = FractionatorSimulator(seed=seed + 1)
    drum = DrumCycleSimulator('DRUM-A', 1, seed=seed + 2, fault_label=fault_label)
    target = drum.target_duration_minutes()

    readings_by_minute: dict[int, dict[str, float]] = {}
    phase_by_minute: dict[int, str] = {}
    for t in range(0, target + 1):
        readings_by_minute[t] = {**furnace.reading_at(t), **fractionator.reading_at(t), **drum.reading_at(t)}
        phase_by_minute[t] = drum.phase_at(t)

    window = ml_features.ROLLING_WINDOW_MINUTES
    rows: list[dict] = []
    for t in range(0, target + 1):
        if t % SAMPLE_INTERVAL_MINUTES != 0 or t + 30 > target:
            continue
        window_start = max(0, t - window + 1)
        history = {
            key: [readings_by_minute[tt][key] for tt in range(window_start, t + 1)]
            for key in config.ALL_PARAMETER_KEYS
        }
        feature_row = ml_features.build_feature_row(history, elapsed_minutes=t, phase=phase_by_minute[t])
        if feature_row is None:
            continue
        future = readings_by_minute[t + 30]
        row = {**feature_row, **{f'{key}_target_30min': future[key] for key in config.ALL_PARAMETER_KEYS}}
        row['source_run_id'] = run_id
        rows.append(row)
    return rows


def main() -> None:
    rng = random.Random(11)
    all_rows: list[dict] = []
    run_ids: list[str] = []

    for i in range(NUM_RUNS):
        run_id = f'param-pred-{i:04d}'
        seed = hash(('dcu-parameter-prediction', run_id)) & 0xFFFFFFFF
        rows = _simulate_run(run_id, seed)
        all_rows.extend(rows)
        run_ids.append(run_id)
        if (i + 1) % 20 == 0 or i == NUM_RUNS - 1:
            print(f'  simulated {i + 1}/{NUM_RUNS} runs, {len(all_rows)} rows so far')

    # Grouped split: a whole run goes to exactly one split, preventing
    # leakage between rows of the same run - same convention as the
    # fault-classifier generator.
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
        cur.execute('DELETE FROM dcu_parameter_prediction_training_dataset')
        psycopg2.extras.execute_values(
            cur,
            f'INSERT INTO dcu_parameter_prediction_training_dataset (source_run_id, split, {", ".join(ALL_COLUMNS)}) VALUES %s',
            [
                (row['source_run_id'], run_split[row['source_run_id']], *(row[col] for col in ALL_COLUMNS))
                for row in all_rows
            ],
        )
        conn.commit()
    print(f'Wrote {len(all_rows)} rows to dcu_parameter_prediction_training_dataset.')


if __name__ == '__main__':
    main()
