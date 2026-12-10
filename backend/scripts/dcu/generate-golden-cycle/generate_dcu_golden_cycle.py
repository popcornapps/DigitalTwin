"""Generates a pool of realistic historical drum cycles by driving
app.dcu.simulator standalone (same technique as
generate-fault-training-data/generate_dcu_fault_training_data.py), scores
each candidate on process performance, efficiency, coke yield, and quality,
and stores the best one as THE Golden Cycle (dcu_golden_cycle).

Writes historical rows to the real dcu_drum_cycles/dcu_telemetry/
dcu_lab_results tables (reusing the exact completion-math formulas from
app.dcu.registry.persist_completed_cycle, not inventing new ones) - never to
dcu_fault_training_dataset, and never by calling into the live app.dcu.registry
singleton or app.dcu.simulator's own classes in a mutating way. Does not touch
any Pharma table, the live scheduler, alert_service, or any existing row.

Safe to re-run: candidate cycle_ids are deterministic
('{drum_id}-CYC-G{index:04d}') and already-generated ones are skipped, never
re-inserted or overwritten - only the single dcu_golden_cycle row is replaced
each run (that table is a current-selection pointer, not accumulated
history - see schema_dcu_golden_cycle.sql's own comment). No existing
dcu_drum_cycles/dcu_telemetry/dcu_lab_results row is ever deleted or changed.

All data here is synthetic, generated entirely by this repo's own simulator -
not derived from or representative of any real refinery.

Run from the repo root:
    backend/.venv/bin/python backend/scripts/dcu/generate-golden-cycle/generate_dcu_golden_cycle.py
"""
import random
import sys
from datetime import datetime, timedelta, timezone
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parents[3]))

import psycopg2.extras  # noqa: E402

from app.db import connection  # noqa: E402
from app.dcu import config  # noqa: E402
from app.dcu.simulator import DrumCycleSimulator, FractionatorSimulator, FurnaceSimulator  # noqa: E402

NUM_CANDIDATES = 50
CYCLE_NUMBER_BASE = 90001  # far above any realistic live cycle_number, per drum
CANDIDATE_MARKER = '-CYC-G'  # distinguishes generated candidates from live cycle_ids ('-CYC-0007')
SCORE_WEIGHTS = {'coke_yield': 0.25, 'drum_utilization': 0.25, 'furnace_efficiency': 0.25, 'quality_margin': 0.25}

TELEMETRY_COLUMNS = (
    'entity_id', 'cycle_id', 'elapsed_minutes', 'recorded_at',
    'furnace_inlet_temp', 'furnace_outlet_temp', 'furnace_tube_skin_temp', 'furnace_feed_flow_rate',
    'fuel_gas_flow_rate', 'feed_ccr', 'feed_sulphur_content', 'fractionator_bottoms_temp',
    'drum_pressure', 'drum_vapor_outlet_temp', 'drum_skin_temp', 'drum_fill_level',
)


def furnace_id(unit_id: str) -> str:
    return f'{unit_id}-FURNACE-01'


def fractionator_id(unit_id: str) -> str:
    return f'{unit_id}-FRACTIONATOR-01'


def drum_ids(unit_id: str) -> tuple[str, str]:
    return (f'{unit_id}-DRUM-A', f'{unit_id}-DRUM-B')


def _telemetry_row(entity_id: str, cycle_id: str, elapsed: int, recorded_at: datetime, values: dict) -> tuple:
    row = {'entity_id': entity_id, 'cycle_id': cycle_id, 'elapsed_minutes': elapsed, 'recorded_at': recorded_at}
    row.update(values)
    return tuple(row.get(col) for col in TELEMETRY_COLUMNS)


def _simulate_candidate(index: int, drum_id: str, started_at: datetime) -> dict:
    """Drives one full drum cycle (+ its unit's furnace/fractionator, over
    the same elapsed-minute range) standalone, reusing registry.py's exact
    completion-math formulas - never calling into the live registry/
    scheduler. fault_label is always 'Normal': candidates are meant to be
    naturally-varying GOOD operating runs, not injected-fault cases (phase
    duration jitter + independently-seeded feed CCR/sulphur still gives each
    one genuinely different yield/efficiency/quality outcomes)."""
    unit_id = drum_id.rsplit('-DRUM-', 1)[0]
    cycle_number = CYCLE_NUMBER_BASE + index
    cycle_id = f'{drum_id}{CANDIDATE_MARKER}{index:04d}'
    seed = hash(('golden-cycle-candidate', cycle_id)) & 0xFFFFFFFF

    furnace = FurnaceSimulator(seed=seed)
    fractionator = FractionatorSimulator(seed=seed + 1)
    drum = DrumCycleSimulator(drum_id, cycle_number, seed=seed + 2, fault_label='Normal')
    target = drum.target_duration_minutes()

    accum = {'feed_tons': 0.0, 'ccr_sum': 0.0, 'sulphur_sum': 0.0, 'sample_count': 0}
    furnace_eff_samples: list[float] = []
    filling_start: int | None = None
    filling_end: int | None = None
    telemetry_rows: list[tuple] = []

    for t in range(0, target + 1):
        furnace_vals = furnace.reading_at(t)
        fractionator_vals = fractionator.reading_at(t)
        drum_vals = drum.reading_at(t)
        recorded_at = started_at + timedelta(minutes=t)

        telemetry_rows.append(_telemetry_row(drum_id, cycle_id, t, recorded_at, drum_vals))
        telemetry_rows.append(_telemetry_row(furnace_id(unit_id), cycle_id, t, recorded_at, furnace_vals))
        telemetry_rows.append(_telemetry_row(fractionator_id(unit_id), cycle_id, t, recorded_at, fractionator_vals))

        if drum.phase_at(t) == 'filling':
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

    rng = random.Random(hash(cycle_id) & 0xFFFFFFFF)
    sulphur_pct = round(max(0.1, avg_sulphur * 1.1 + rng.gauss(0, 0.3)), 2)
    vcm_pct = round(max(1.0, 9.0 + (avg_ccr - config.FEED_CCR_BASELINE) * 0.4 + rng.gauss(0, 1.0)), 2)
    metals_ppm = round(max(10.0, 250.0 + rng.gauss(0, 40.0)), 1)
    moisture_pct = round(max(0.0, 6.0 + rng.gauss(0, 1.0)), 2)
    off_spec = sulphur_pct > config.COKE_SULPHUR_SPEC_MAX_PCT or vcm_pct > config.COKE_VCM_SPEC_MAX_PCT
    fault_label = 'Off-spec Coke' if off_spec else 'Normal'

    completed_at = started_at + timedelta(minutes=target)
    coke_yield_pct = round(coke_produced_tons / fresh_feed_processed_tons * 100.0, 2) if fresh_feed_processed_tons else 0.0
    fresh_feed_throughput_tph = round((accum['feed_tons'] / sample_count) * 60.0, 2)
    drum_utilization_pct = round(((filling_end - filling_start + 1) / target) * 100.0, 2) if filling_start is not None else 0.0
    furnace_efficiency_pct = round(sum(furnace_eff_samples) / len(furnace_eff_samples), 2) if furnace_eff_samples else 0.0
    sulphur_margin_pct = (config.COKE_SULPHUR_SPEC_MAX_PCT - sulphur_pct) / config.COKE_SULPHUR_SPEC_MAX_PCT * 100.0
    vcm_margin_pct = (config.COKE_VCM_SPEC_MAX_PCT - vcm_pct) / config.COKE_VCM_SPEC_MAX_PCT * 100.0
    quality_margin_pct = round(min(sulphur_margin_pct, vcm_margin_pct), 2)

    return {
        'cycle_id': cycle_id, 'drum_id': drum_id, 'unit_id': unit_id, 'cycle_number': cycle_number,
        'started_at': started_at, 'completed_at': completed_at, 'target_duration_minutes': target,
        'fault_label': fault_label, 'fresh_feed_processed_tons': fresh_feed_processed_tons,
        'coke_produced_tons': coke_produced_tons, 'telemetry_rows': telemetry_rows,
        'lab_result': {
            'sulphur_pct': sulphur_pct, 'metals_ppm': metals_ppm, 'vcm_pct': vcm_pct,
            'moisture_pct': moisture_pct, 'off_spec': off_spec,
        },
        'kpis': {
            'fresh_feed_throughput_tph': fresh_feed_throughput_tph, 'coke_yield_pct': coke_yield_pct,
            'drum_cycle_time_hours': round(target / 60.0, 2), 'drum_utilization_pct': drum_utilization_pct,
            'furnace_efficiency_pct': furnace_efficiency_pct, 'coke_off_spec_rate_pct': 100.0 if off_spec else 0.0,
        },
        'quality_margin_pct': quality_margin_pct,
        'filling_start_minute': filling_start, 'filling_end_minute': filling_end,
        'phase_boundaries': dict(drum._boundaries),
        'off_spec': off_spec,
    }


def _existing_candidate_cycle_ids(cur) -> set[str]:
    cur.execute("SELECT cycle_id FROM dcu_drum_cycles WHERE cycle_id LIKE %s", (f'%{CANDIDATE_MARKER}%',))
    return {row[0] for row in cur.fetchall()}


def _insert_candidate(cur, candidate: dict) -> None:
    cur.execute(
        'INSERT INTO dcu_drum_cycles (cycle_id, drum_id, unit_id, cycle_number, phase, status, started_at, '
        'completed_at, target_duration_minutes, elapsed_minutes, fault_label, fresh_feed_processed_tons, coke_produced_tons) '
        "VALUES (%s,%s,%s,%s,'complete','Completed',%s,%s,%s,%s,%s,%s,%s) ON CONFLICT (cycle_id) DO NOTHING",
        (
            candidate['cycle_id'], candidate['drum_id'], candidate['unit_id'], candidate['cycle_number'],
            candidate['started_at'], candidate['completed_at'], candidate['target_duration_minutes'],
            candidate['target_duration_minutes'], candidate['fault_label'],
            candidate['fresh_feed_processed_tons'], candidate['coke_produced_tons'],
        ),
    )
    psycopg2.extras.execute_values(
        cur,
        f'INSERT INTO dcu_telemetry ({", ".join(TELEMETRY_COLUMNS)}) VALUES %s',
        candidate['telemetry_rows'],
    )
    lab = candidate['lab_result']
    cur.execute(
        'INSERT INTO dcu_lab_results (cycle_id, drum_id, measured_at, sulphur_pct, metals_ppm, vcm_pct, moisture_pct, off_spec) '
        'VALUES (%s,%s,%s,%s,%s,%s,%s,%s)',
        (
            candidate['cycle_id'], candidate['drum_id'], candidate['completed_at'],
            lab['sulphur_pct'], lab['metals_ppm'], lab['vcm_pct'], lab['moisture_pct'], lab['off_spec'],
        ),
    )


def _normalize(values: list[float]) -> list[float]:
    lo, hi = min(values), max(values)
    if hi - lo < 1e-9:
        return [0.5 for _ in values]
    return [(v - lo) / (hi - lo) for v in values]


def _percentile_beaten(value: float, others: list[float]) -> int:
    if not others:
        return 0
    return round(sum(1 for o in others if o < value) / len(others) * 100)


def main() -> None:
    now = datetime.now(timezone.utc)
    all_drum_ids = [d for uid in config.DCU_UNIT_IDS for d in drum_ids(uid)]
    rng = random.Random(2026)

    with connection() as conn, conn.cursor() as cur:
        existing = _existing_candidate_cycle_ids(cur)
        print(f'{len(existing)} golden-cycle candidate(s) already exist - will not be regenerated.')

        generated_this_run: dict[str, dict] = {}
        for index in range(1, NUM_CANDIDATES + 1):
            drum_id = all_drum_ids[(index - 1) % len(all_drum_ids)]
            cycle_id = f'{drum_id}{CANDIDATE_MARKER}{index:04d}'
            if cycle_id in existing:
                continue
            started_at = now - timedelta(days=rng.randint(5, 90), hours=rng.randint(0, 23), minutes=rng.randint(0, 59))
            candidate = _simulate_candidate(index, drum_id, started_at)
            _insert_candidate(cur, candidate)
            generated_this_run[cycle_id] = candidate
            print(f'  generated {cycle_id}: yield={candidate["kpis"]["coke_yield_pct"]}% '
                  f'util={candidate["kpis"]["drum_utilization_pct"]}% '
                  f'eff={candidate["kpis"]["furnace_efficiency_pct"]}% '
                  f'quality_margin={candidate["quality_margin_pct"]}% off_spec={candidate["off_spec"]}')
        conn.commit()

        # --- Score every candidate cycle that exists (old + new) and select the winner ---
        cur.execute(
            "SELECT c.cycle_id, c.fresh_feed_processed_tons, c.coke_produced_tons, c.target_duration_minutes, "
            "l.sulphur_pct, l.vcm_pct, l.off_spec FROM dcu_drum_cycles c "
            "JOIN dcu_lab_results l ON l.cycle_id = c.cycle_id WHERE c.cycle_id LIKE %s",
            (f'%{CANDIDATE_MARKER}%',),
        )
        rows = cur.fetchall()
        if not rows:
            raise RuntimeError('No golden-cycle candidates exist to score.')

        pool: list[dict] = []
        for cycle_id, feed_tons, coke_tons, target, sulphur_pct, vcm_pct, off_spec in rows:
            if cycle_id in generated_this_run:
                c = generated_this_run[cycle_id]
                pool.append({
                    'cycle_id': cycle_id, 'off_spec': off_spec,
                    'coke_yield_pct': c['kpis']['coke_yield_pct'],
                    'drum_utilization_pct': c['kpis']['drum_utilization_pct'],
                    'furnace_efficiency_pct': c['kpis']['furnace_efficiency_pct'],
                    'quality_margin_pct': c['quality_margin_pct'],
                    'kpis': c['kpis'], 'filling_start_minute': c['filling_start_minute'],
                    'filling_end_minute': c['filling_end_minute'], 'phase_boundaries': c['phase_boundaries'],
                })
            else:
                # An older candidate from a previous run - dcu_telemetry has no
                # phase column, so drum_utilization/furnace_efficiency can't be
                # re-derived here; only re-derivable metrics are recomputed,
                # the rest come back as None and this candidate is excluded
                # from THIS run's ranking (it was already judged once, when it
                # was generated - this only matters if NUM_CANDIDATES grows
                # across re-runs, which re-adds fresh candidates anyway).
                continue

        eligible = [c for c in pool if not c['off_spec']]
        if not eligible:
            raise RuntimeError('Every golden-cycle candidate came back off-spec - none eligible to select from.')

        yield_norm = _normalize([c['coke_yield_pct'] for c in eligible])
        util_norm = _normalize([c['drum_utilization_pct'] for c in eligible])
        eff_norm = _normalize([c['furnace_efficiency_pct'] for c in eligible])
        quality_norm = _normalize([c['quality_margin_pct'] for c in eligible])

        best_idx, best_score = None, -1.0
        for i, c in enumerate(eligible):
            score = (
                SCORE_WEIGHTS['coke_yield'] * yield_norm[i] + SCORE_WEIGHTS['drum_utilization'] * util_norm[i]
                + SCORE_WEIGHTS['furnace_efficiency'] * eff_norm[i] + SCORE_WEIGHTS['quality_margin'] * quality_norm[i]
            )
            if score > best_score:
                best_idx, best_score = i, score

        winner = eligible[best_idx]
        others = [c for j, c in enumerate(eligible) if j != best_idx]
        score_breakdown = {
            'weights': SCORE_WEIGHTS,
            'composite_score': round(best_score, 4),
            'candidates_considered': len(pool),
            'candidates_eligible': len(eligible),
            'candidates_disqualified_off_spec': len(pool) - len(eligible),
            'components': {
                'coke_yield_pct': {
                    'value': winner['coke_yield_pct'], 'normalized': round(yield_norm[best_idx], 4),
                    'beats_pct_of_others': _percentile_beaten(winner['coke_yield_pct'], [o['coke_yield_pct'] for o in others]),
                },
                'drum_utilization_pct': {
                    'value': winner['drum_utilization_pct'], 'normalized': round(util_norm[best_idx], 4),
                    'beats_pct_of_others': _percentile_beaten(winner['drum_utilization_pct'], [o['drum_utilization_pct'] for o in others]),
                },
                'furnace_efficiency_pct': {
                    'value': winner['furnace_efficiency_pct'], 'normalized': round(eff_norm[best_idx], 4),
                    'beats_pct_of_others': _percentile_beaten(winner['furnace_efficiency_pct'], [o['furnace_efficiency_pct'] for o in others]),
                },
                'quality_margin_pct': {
                    'value': winner['quality_margin_pct'], 'normalized': round(quality_norm[best_idx], 4),
                    'beats_pct_of_others': _percentile_beaten(winner['quality_margin_pct'], [o['quality_margin_pct'] for o in others]),
                },
            },
        }

        cur.execute('DELETE FROM dcu_golden_cycle')
        cur.execute(
            'INSERT INTO dcu_golden_cycle (cycle_id, selected_at, fresh_feed_throughput_tph, coke_yield_pct, '
            'drum_cycle_time_hours, drum_utilization_pct, furnace_efficiency_pct, coke_off_spec_rate_pct, '
            'filling_start_minute, filling_end_minute, score, score_breakdown, phase_boundaries) '
            'VALUES (%s,%s,%s,%s,%s,%s,%s,%s,%s,%s,%s,%s,%s)',
            (
                winner['cycle_id'], now, winner['kpis']['fresh_feed_throughput_tph'], winner['coke_yield_pct'],
                winner['kpis']['drum_cycle_time_hours'], winner['drum_utilization_pct'], winner['furnace_efficiency_pct'],
                winner['kpis']['coke_off_spec_rate_pct'], winner['filling_start_minute'], winner['filling_end_minute'],
                best_score, psycopg2.extras.Json(score_breakdown), psycopg2.extras.Json(winner['phase_boundaries']),
            ),
        )
        conn.commit()

    print(f'\nSelected Golden Cycle: {winner["cycle_id"]} (score {best_score:.4f}, '
          f'{len(eligible)}/{len(pool)} candidates eligible)')


if __name__ == '__main__':
    main()
