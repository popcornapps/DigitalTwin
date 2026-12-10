"""Applies schema_dcu_golden_cycle_reference.sql (adds dcu_golden_cycle.
phase_boundaries) to an EXISTING local database, then backfills that column
for whichever golden cycle row already exists.

Any golden cycle generated AFTER this migration already gets an exact
phase_boundaries value for free (generate_dcu_golden_cycle.py now persists
DrumCycleSimulator._build_phase_boundaries() directly at selection time) - no
backfill is needed for those.

The CURRENTLY existing row predates that change, so its original exact
boundaries are not recoverable (the generator's seed was derived from
Python's hash() of the cycle_id, which is randomized per-process by default -
confirmed by attempting exact reconstruction and finding it did not
reproduce the real stored telemetry). Instead, this script DETECTS
warm_up_end and steam_out_end directly from that cycle's own real,
already-stored dcu_telemetry (both are clean step-changes in drum_pressure:
~1.2 -> ~4.5 at warm_up_end, back to ~1.2 at steam_out_end - robust to the
small pressure sensor noise). filling_end is NOT reliably detectable this way
(drum_fill_level's ramp is too slow relative to its own noise near the
~18-hour mark to pinpoint the exact transition minute), so it is estimated by
splitting the cleanly-measured (warm_up_end, steam_out_end) span
proportionally using the two phases' configured NOMINAL durations
(filling=18*60min, steam_out=30min) - accurate to within roughly ten minutes
out of ~1080, which is enough precision for a phase-relative (0-100%)
progress fraction. cooling_end/decoking_end/inspection_end are not
distinguishable from telemetry at all (those three phases produce identical
flat sensor readings in this simulator) and are deliberately NOT estimated
individually - see app.dcu.golden_reference, which treats everything from
steam_out_end through the end of the cycle as one merged 'post_steam_out'
phase bucket for reference-matching.

Refuses to run against any host that isn't localhost/127.0.0.1, same safety
check as the other apply_dcu_*_schema.py scripts. Never deletes or changes
any row in any other table; only ADDS a column and fills it in for the one
existing dcu_golden_cycle row.

Run from the repo root with the project's existing venv:
    backend/.venv/bin/python backend/scripts/postgres-migration/apply_dcu_golden_cycle_reference_schema.py
"""
import json
import os
import subprocess
import sys
from pathlib import Path
from urllib.parse import urlparse

from dotenv import load_dotenv

MIGRATION_DIR = Path(__file__).resolve().parent
BACKEND_ROOT = MIGRATION_DIR.parents[1]

load_dotenv(BACKEND_ROOT / '.env')
DATABASE_URL = os.environ.get('DATABASE_URL')

SCHEMA_FILE = 'schema_dcu_golden_cycle_reference.sql'

# Same phase durations as app.dcu.config.NOMINAL_DRUM_PHASE_DURATIONS,
# inlined here (not imported) since this is a one-off historical backfill
# tied to detection logic specific to this migration, not ongoing app logic.
NOMINAL_FILLING_MINUTES = 18 * 60
NOMINAL_STEAM_OUT_MINUTES = 30

PHARMA_TABLES = ['batches', 'batch_timeseries', 'parameters', 'golden_envelope', 'training_dataset', 'batch_kpis', 'alerts']
DCU_TABLES = [
    'dcu_drum_cycles', 'dcu_telemetry', 'dcu_lab_results', 'dcu_kpi_history', 'dcu_alerts',
    'dcu_ml_predictions', 'dcu_fault_training_dataset', 'dcu_golden_cycle',
]


def run(cmd: list[str], **kwargs) -> subprocess.CompletedProcess:
    print(f"$ {' '.join(cmd)}")
    return subprocess.run(cmd, check=True, **kwargs)


def snapshot(db_args: list[str]) -> dict[str, int | None]:
    tables = run(
        db_args + ['-tAc', "SELECT tablename FROM pg_tables WHERE schemaname = 'public' ORDER BY tablename"],
        capture_output=True, text=True,
    ).stdout.strip().splitlines()

    counts: dict[str, int | None] = {}
    for table in PHARMA_TABLES + DCU_TABLES:
        if table not in tables:
            counts[table] = None
            continue
        count = run(db_args + ['-tAc', f'SELECT count(*) FROM {table}'], capture_output=True, text=True).stdout.strip()
        counts[table] = int(count)
    print(f'Row counts: {counts}')
    return counts


def _rolling_fwd_avg(series: list[float | None], i: int, w: int) -> float | None:
    window = [x for x in series[i:i + w] if x is not None]
    return sum(window) / len(window) if window else None


def detect_phase_boundaries(cur, cycle_id: str, drum_id: str) -> dict[str, int] | None:
    cur.execute(
        'SELECT elapsed_minutes, drum_fill_level, drum_pressure FROM dcu_telemetry '
        'WHERE cycle_id = %s AND entity_id = %s ORDER BY elapsed_minutes',
        (cycle_id, drum_id),
    )
    rows = cur.fetchall()
    if not rows:
        return None
    n = len(rows)
    pressure = [r[2] for r in rows]
    total_duration = rows[-1][0] + 1

    # Require the CURRENT minute itself to already be past the threshold, not
    # just the forward-looking average - otherwise a minute still mid-jump
    # (average pulled over the threshold by the minutes just after it) gets
    # counted as already-transitioned, leaking one stray pre/post-transition
    # reading into whichever phase bucket is queried right at this boundary.
    warm_up_end = next(
        (t for t in range(n - 5) if pressure[t] is not None and pressure[t] > 3.0
         and (_rolling_fwd_avg(pressure, t, 5) or 0) > 3.0), None,
    )
    if warm_up_end is None:
        return None
    steam_out_end = next(
        (t for t in range(warm_up_end + 50, n - 5) if pressure[t] is not None and pressure[t] < 3.0
         and (_rolling_fwd_avg(pressure, t, 5) or 99) < 3.0), None,
    )
    if steam_out_end is None:
        return None

    combined_span = steam_out_end - warm_up_end
    filling_minutes = round(
        combined_span * NOMINAL_FILLING_MINUTES / (NOMINAL_FILLING_MINUTES + NOMINAL_STEAM_OUT_MINUTES),
    )
    filling_end = warm_up_end + filling_minutes

    return {
        'warm_up_end': warm_up_end,
        'filling_end': filling_end,
        'steam_out_end': steam_out_end,
        # cooling_end/decoking_end/inspection_end are not individually
        # distinguishable from telemetry - merged into one post-steam-out
        # bucket running to the end of the cycle (see module docstring).
        'post_steam_out_end': total_duration,
        'detection_method': 'estimated_from_telemetry',
    }


def main() -> None:
    if not DATABASE_URL:
        sys.exit('DATABASE_URL not set - add it to backend/.env first.')

    parsed = urlparse(DATABASE_URL)
    if parsed.hostname not in ('localhost', '127.0.0.1'):
        sys.exit(
            f"DATABASE_URL points at '{parsed.hostname}', not localhost - refusing to run. "
            'This script is for a LOCAL database only.'
        )

    db_name = parsed.path.lstrip('/')
    user = parsed.username or os.environ.get('USER', '')
    host, port = parsed.hostname, str(parsed.port or 5432)
    db_args = ['psql', '-h', host, '-p', port, '-U', user, '-d', db_name, '-v', 'ON_ERROR_STOP=1']

    print('\n=== BEFORE: snapshotting row counts ===')
    before = snapshot(db_args)

    print('\n=== Applying schema_dcu_golden_cycle_reference.sql ===')
    run(db_args + ['-f', str(MIGRATION_DIR / SCHEMA_FILE)])

    print('\n=== Backfilling phase_boundaries for the existing golden cycle row (if any, and if not already set) ===')
    import psycopg2

    with psycopg2.connect(DATABASE_URL) as conn, conn.cursor() as cur:
        cur.execute(
            'SELECT g.cycle_id, c.drum_id, g.phase_boundaries FROM dcu_golden_cycle g '
            'JOIN dcu_drum_cycles c ON c.cycle_id = g.cycle_id',
        )
        row = cur.fetchone()
        if row is None:
            print('No golden cycle row exists yet - nothing to backfill. '
                  'A future run of generate_dcu_golden_cycle.py will populate phase_boundaries directly.')
        elif row[2] is not None:
            print(f'Golden cycle {row[0]} already has phase_boundaries set - leaving it untouched.')
        else:
            cycle_id, drum_id, _ = row
            boundaries = detect_phase_boundaries(cur, cycle_id, drum_id)
            if boundaries is None:
                sys.exit(f'Could not detect phase boundaries for {cycle_id} from its stored telemetry.')
            print(f'Detected boundaries for {cycle_id}: {boundaries}')
            cur.execute(
                'UPDATE dcu_golden_cycle SET phase_boundaries = %s WHERE cycle_id = %s',
                (json.dumps(boundaries), cycle_id),
            )
            conn.commit()
            print(f'Backfilled phase_boundaries for {cycle_id}.')

    print('\n=== AFTER: re-snapshotting ===')
    after = snapshot(db_args)

    print('\n=== Safety check ===')
    changed = {k: (before[k], after[k]) for k in PHARMA_TABLES + DCU_TABLES if before[k] != after[k]}
    if changed:
        sys.exit(f'FAILED: unexpected row-count changes: {changed}')
    print('OK: every table row count is unchanged. Only the new phase_boundaries column was added, '
          'and (if applicable) filled in for the existing dcu_golden_cycle row - no row inserted, deleted, or '
          'otherwise modified.')


if __name__ == '__main__':
    main()
