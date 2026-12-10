"""Standalone smoke test for app.dcu.simulator/registry - seeds the 4 DCU
entities, ticks forward, and prints a summary so it's obvious at a glance
that Drum-A/B are offset, each fault mode visibly moves its parameters (not
just its label), and persistence/auto-restart work. Writes real rows to the
local dcu_* tables (same DATABASE_URL as the running app) - safe to re-run.

Run from the repo root:
    backend/.venv/bin/python backend/scripts/dcu/smoke_test_simulator.py
"""
import sys
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parents[2]))

from app.db import connection  # noqa: E402
from app.dcu.registry import DcuRegistry  # noqa: E402
from app.dcu.simulator import DrumCycleSimulator, FurnaceSimulator  # noqa: E402


def _reset_dcu_tables() -> None:
    """These tables hold nothing but this script's own prior runs at this
    point in the project - safe to clear so re-running isn't a cycle_id
    collision. Never touches any Pharma table."""
    with connection() as conn, conn.cursor() as cur:
        for table in ('dcu_lab_results', 'dcu_ml_predictions', 'dcu_telemetry', 'dcu_drum_cycles'):
            cur.execute(f'DELETE FROM {table}')
        conn.commit()


def check_fault_visibly_moves_parameters() -> None:
    print('=== Fault physics check (Normal vs each fault, same seed) ===')
    spreads = {}
    for fault in ('Normal', 'Foam-over Risk', 'Abnormal Drum Cycle', 'Uneven Cooling'):
        sim = DrumCycleSimulator('DRUM-A', 1, seed=42, fault_label=fault)
        b = sim._boundaries
        mid_fill_t = b['filling_end'] * 0.8
        reading = sim.reading_at(mid_fill_t, apply_noise=False)
        mid_cooling_t = b['steam_out_end'] + (b['cooling_end'] - b['steam_out_end']) * 0.6
        spread = sim.skin_temp_spread_at(mid_cooling_t)
        spreads[fault] = spread
        target = sim.target_duration_minutes()
        print(
            f'{fault:22s} target_duration={target:6d}  fill_level@80%fill={reading["drum_fill_level"]:6.2f}  '
            f'skin_temp_spread@60%cooling={spread:6.2f}'
        )

    assert spreads['Uneven Cooling'] > spreads['Normal'] + 10, 'Uneven Cooling should keep a materially larger skin-temp spread than Normal'
    assert spreads['Foam-over Risk'] == spreads['Normal'], 'Foam-over Risk should not affect skin-temp spread'
    print('OK: Uneven Cooling spread is materially larger than Normal.')

    furnace_normal = FurnaceSimulator(seed=1)
    furnace_fouling = FurnaceSimulator(seed=1, force_fault='Furnace Fouling')
    r_normal = furnace_normal.reading_at(100, apply_noise=False)
    r_fouling = furnace_fouling.reading_at(100, apply_noise=False)
    print(
        f'\nFurnace Normal:   tube_skin_temp={r_normal["furnace_tube_skin_temp"]:.1f}  fuel_gas_flow={r_normal["fuel_gas_flow_rate"]:.1f}'
    )
    print(
        f'Furnace Fouling:  tube_skin_temp={r_fouling["furnace_tube_skin_temp"]:.1f}  fuel_gas_flow={r_fouling["fuel_gas_flow_rate"]:.1f}'
    )
    assert r_fouling['furnace_tube_skin_temp'] > r_normal['furnace_tube_skin_temp'], 'Fouling should raise tube skin temp'
    assert r_fouling['fuel_gas_flow_rate'] > r_normal['fuel_gas_flow_rate'], 'Fouling should raise fuel gas flow'

    furnace_offspec = FurnaceSimulator(seed=2, force_offspec=True)
    furnace_onspec = FurnaceSimulator(seed=2, force_offspec=False)
    ccr_off, sulphur_off = furnace_offspec.lab_values_at(0)
    ccr_on, sulphur_on = furnace_onspec.lab_values_at(0)
    print(f'\nFeed quality on-spec:  CCR={ccr_on:.2f}  sulphur={sulphur_on:.2f}')
    print(f'Feed quality off-spec: CCR={ccr_off:.2f}  sulphur={sulphur_off:.2f}')
    assert ccr_off > ccr_on and sulphur_off > sulphur_on, 'Off-spec window should raise feed CCR/sulphur'
    print('\nAll fault-physics assertions passed.\n')


def main() -> None:
    check_fault_visibly_moves_parameters()

    print('=== Registry tick test (writes to Postgres) ===')
    _reset_dcu_tables()
    registry = DcuRegistry()
    registry.seed_defaults()

    entities = registry.list_entities()
    for e in entities:
        print(f"seeded: {e['entity_id']:14s} phase={e.get('phase'):10s} elapsed={e['elapsed_minutes']}")
    phases = {e['entity_id']: e['phase'] for e in entities if e['kind'] == 'drum'}
    assert phases['DRUM-A'] != phases['DRUM-B'], 'Drum-A/B should be offset, not in the same phase'
    print('OK: Drum-A and Drum-B are in different phases at seed time.\n')

    ticks = 0
    completions = 0
    max_ticks = 200_000  # generous upper bound so a hang fails fast instead of looping forever
    while completions < 1 and ticks < max_ticks:
        completed = registry.tick_all()
        ticks += 1
        for drum_id in completed:
            registry.persist_completed_cycle(drum_id)
            completions += 1
            print(f'tick {ticks}: {drum_id} cycle completed and persisted; next cycle auto-started')
    registry.flush_continuous_telemetry()

    assert completions >= 1, f'Expected at least one drum cycle to complete within {max_ticks} ticks'
    print(f'\nOK: observed {completions} drum cycle completion(s) after {ticks} ticks.')


if __name__ == '__main__':
    main()
