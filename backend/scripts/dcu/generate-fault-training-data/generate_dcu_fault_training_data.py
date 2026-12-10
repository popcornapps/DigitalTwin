"""Generates synthetic, labeled training data for the DCU fault classifier by
driving app.dcu.simulator across many independent synthetic runs. Each run
pins ONE clean label for its whole duration (via FurnaceSimulator's
force_fault/force_offspec, or DrumCycleSimulator's fault_label), so labels
are unambiguous - deliberately simpler than the live demo, where Furnace
Fouling and a drum-owned fault run on independent schedules and can overlap
(see app.dcu.simulator's module docstring).

Writes to dcu_fault_training_dataset only - never touches any Pharma table
or any other DCU table. Safe to re-run (clears its own rows first).

All data here is synthetic, generated entirely by this repo's own simulator -
not derived from or representative of any real refinery. See
train_dcu_fault_classifier.py for the model trained on it.

Run from the repo root:
    backend/.venv/bin/python backend/scripts/dcu/generate-fault-training-data/generate_dcu_fault_training_data.py
"""
import random
import sys
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parents[3]))

import psycopg2.extras  # noqa: E402

from app.db import connection  # noqa: E402
from app.dcu import config  # noqa: E402
from app.dcu.simulator import DrumCycleSimulator, FractionatorSimulator, FurnaceSimulator  # noqa: E402

RUNS_PER_LABEL = 40
SAMPLE_INTERVAL_MINUTES = 30
SLOPE_WINDOW_SAMPLES = 2  # slope computed over SAMPLE_INTERVAL_MINUTES * SLOPE_WINDOW_SAMPLES minutes
TRAIN_FRACTION, VAL_FRACTION = 0.7, 0.15  # remaining ~0.15 goes to test

FEATURE_COLUMNS = (
    'furnace_inlet_temp', 'furnace_outlet_temp', 'furnace_tube_skin_temp', 'furnace_feed_flow_rate',
    'fuel_gas_flow_rate', 'feed_ccr', 'feed_sulphur_content', 'fractionator_bottoms_temp',
    'drum_pressure', 'drum_vapor_outlet_temp', 'drum_skin_temp', 'drum_fill_level',
    'furnace_tube_skin_temp_slope', 'drum_fill_level_slope', 'cycle_elapsed_vs_expected_ratio', 'drum_skin_temp_spread',
    'phase_index',
)
# Several faults only manifest during one drum phase - without telling the
# model which phase a row was sampled from, it can't distinguish "fault
# hasn't manifested yet in this phase" from "no fault." Ordinal, matches the
# comment in schema_dcu_ml_predictions.sql.
PHASE_INDEX = {
    'warm_up': 0, 'filling': 1, 'steam_out': 2, 'cooling': 3, 'decoking': 4, 'inspection': 5, 'complete': 6,
}


def _label_to_sim_args(label: str) -> tuple[str | None, bool, str]:
    """Returns (furnace_force_fault, furnace_force_offspec, drum_fault_label)
    - the single clean-label mapping this generator uses (see module
    docstring for why this is simpler than the live demo)."""
    if label == 'Furnace Fouling':
        return 'Furnace Fouling', False, 'Normal'
    if label == 'Off-spec Coke':
        return None, True, 'Normal'
    if label in ('Foam-over Risk', 'Abnormal Drum Cycle', 'Uneven Cooling'):
        return None, False, label
    return None, False, 'Normal'


def _row_label(run_label: str, phase: str) -> str:
    """Foam-over Risk and Uneven Cooling are phase-scoped effects (only
    applied during 'filling'/'cooling' respectively - see simulator.py) - a
    row sampled from any OTHER phase of that same run is genuinely
    indistinguishable from Normal and must be labeled as such, or the
    classifier is being asked to learn a distinction that isn't actually
    present in the features. Abnormal Drum Cycle (duration_ratio) and
    Furnace Fouling/Off-spec Coke (forced for the whole run) are true whole-run
    signals and keep the run's label for every row."""
    if run_label == 'Foam-over Risk' and phase != 'filling':
        return 'Normal'
    if run_label == 'Uneven Cooling' and phase != 'cooling':
        return 'Normal'
    return run_label


def _simulate_run(run_id: str, label: str, seed: int) -> list[dict]:
    furnace_fault, furnace_offspec, drum_fault = _label_to_sim_args(label)
    furnace = FurnaceSimulator(seed=seed, force_fault=furnace_fault, force_offspec=furnace_offspec)
    fractionator = FractionatorSimulator(seed=seed + 2)
    drum = DrumCycleSimulator('DRUM-A', 1, seed=seed + 1, fault_label=drum_fault)

    nominal_total = sum(config.NOMINAL_DRUM_PHASE_DURATIONS.values())
    duration_ratio = round(drum.target_duration_minutes() / nominal_total, 4)
    target = drum.target_duration_minutes()

    furnace_skin_history: list[float] = []
    fill_level_history: list[float] = []
    rows: list[dict] = []

    for t in range(0, target + 1):
        furnace_values = furnace.reading_at(t)
        fractionator_values = fractionator.reading_at(t)
        drum_values = drum.reading_at(t)
        furnace_skin_history.append(furnace_values['furnace_tube_skin_temp'])
        fill_level_history.append(drum_values['drum_fill_level'])

        if t % SAMPLE_INTERVAL_MINUTES == 0 and len(furnace_skin_history) > SLOPE_WINDOW_SAMPLES:
            skin_slope = round(
                (furnace_skin_history[-1] - furnace_skin_history[-1 - SLOPE_WINDOW_SAMPLES]) / SLOPE_WINDOW_SAMPLES, 4,
            )
            fill_slope = round(
                (fill_level_history[-1] - fill_level_history[-1 - SLOPE_WINDOW_SAMPLES]) / SLOPE_WINDOW_SAMPLES, 4,
            )
            rows.append({
                **furnace_values, **fractionator_values, **drum_values,
                'furnace_tube_skin_temp_slope': skin_slope,
                'drum_fill_level_slope': fill_slope,
                'cycle_elapsed_vs_expected_ratio': duration_ratio,
                'drum_skin_temp_spread': drum.skin_temp_spread_at(t),
                'phase_index': PHASE_INDEX[drum.phase_at(t)],
                'source_run_id': run_id,
                'label': _row_label(label, drum.phase_at(t)),
            })
    return rows


def main() -> None:
    rng = random.Random(7)
    runs_by_label: dict[str, list[str]] = {label: [] for label in config.FAULT_MODES}
    all_rows: list[dict] = []

    for label in config.FAULT_MODES:
        for i in range(RUNS_PER_LABEL):
            run_id = f'{label.replace(" ", "_").replace("-", "_")}-{i:03d}'
            seed = hash((label, i)) & 0xFFFFFFFF
            all_rows.extend(_simulate_run(run_id, label, seed))
            runs_by_label[label].append(run_id)

    # Grouped split: an entire run goes to exactly one split, never spread
    # across splits - prevents leakage between rows of the same run, and
    # since each label's run count is split the same way, class balance is
    # preserved in train/val/test alike.
    run_split: dict[str, str] = {}
    for label, run_ids in runs_by_label.items():
        shuffled = list(run_ids)
        rng.shuffle(shuffled)
        n_train = int(len(shuffled) * TRAIN_FRACTION)
        n_val = int(len(shuffled) * VAL_FRACTION)
        for run_id in shuffled[:n_train]:
            run_split[run_id] = 'train'
        for run_id in shuffled[n_train:n_train + n_val]:
            run_split[run_id] = 'val'
        for run_id in shuffled[n_train + n_val:]:
            run_split[run_id] = 'test'

    print(f'Generated {len(all_rows)} rows across {sum(len(v) for v in runs_by_label.values())} runs:')
    for label, run_ids in runs_by_label.items():
        print(f'  {label:22s} {len(run_ids)} runs')

    with connection() as conn, conn.cursor() as cur:
        cur.execute('DELETE FROM dcu_fault_training_dataset')
        psycopg2.extras.execute_values(
            cur,
            f'INSERT INTO dcu_fault_training_dataset (source_run_id, label, split, {", ".join(FEATURE_COLUMNS)}) VALUES %s',
            [
                (row['source_run_id'], row['label'], run_split[row['source_run_id']], *(row[col] for col in FEATURE_COLUMNS))
                for row in all_rows
            ],
        )
        conn.commit()
    print(f'\nWrote {len(all_rows)} rows to dcu_fault_training_dataset.')


if __name__ == '__main__':
    main()
