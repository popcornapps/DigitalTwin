"""One-time cleanup: the Golden Cycle generator (scripts/dcu/generate-golden-
cycle) originally persisted all 50 candidate cycles it scored, not just the
one it selected - this script deletes the other 49, keeping ONLY the cycle
currently referenced by dcu_golden_cycle (identified by its own 'cycle_id'
column, not hardcoded here). The Golden Cycle page/endpoint
(GET /api/dcu/golden-cycle) already only ever reads that one selected cycle,
so this has no effect on it - confirmed before writing this script.

Side effect (expected, confirmed with the user before running): plant-wide
KPI rollups (app.dcu.kpi_service) previously averaged over all 50 of these
synthetic 'Completed' cycles, since they were the only completed cycles that
existed. This script does NOT change kpi_service.py - that's a separate,
deliberate code fix (kpi_service.py now excludes golden-candidate cycle_ids
from its rollup query entirely, see that file's own changes) so this
cleanup and the code fix are independently verifiable.

Deletes, in FK-safe order, every row for the 49 non-selected candidates
(cycle_id LIKE '%-CYC-G%' AND cycle_id != selected): dcu_ml_predictions,
dcu_telemetry, dcu_lab_results, then dcu_drum_cycles itself. Does not touch
dcu_golden_cycle, dcu_units, or any *_training_dataset table.

Run from the repo root with the project's existing venv:
    backend/.venv/bin/python backend/scripts/postgres-migration/apply_dcu_golden_cycle_single_reference_migration.py
"""
import os
import sys
from pathlib import Path
from urllib.parse import urlparse

from dotenv import load_dotenv

MIGRATION_DIR = Path(__file__).resolve().parent
BACKEND_ROOT = MIGRATION_DIR.parents[1]
sys.path.insert(0, str(BACKEND_ROOT))

load_dotenv(BACKEND_ROOT / '.env')
DATABASE_URL = os.environ.get('DATABASE_URL')

GOLDEN_CANDIDATE_PATTERN = '%-CYC-G%'


def main() -> None:
    if not DATABASE_URL:
        sys.exit('DATABASE_URL not set - add it to backend/.env first.')
    parsed = urlparse(DATABASE_URL)
    if parsed.hostname not in ('localhost', '127.0.0.1'):
        sys.exit(f"DATABASE_URL points at '{parsed.hostname}', not localhost - refusing to run.")

    from app.db import connection

    with connection() as conn, conn.cursor() as cur:
        cur.execute('SELECT cycle_id FROM dcu_golden_cycle ORDER BY id DESC LIMIT 1')
        row = cur.fetchone()
        if row is None:
            sys.exit('No Golden Cycle is currently selected (dcu_golden_cycle is empty) - refusing to run, nothing to preserve.')
        selected_cycle_id = row[0]
        print(f'Selected Golden Cycle (will be preserved): {selected_cycle_id}')

        cur.execute(
            "SELECT count(*) FROM dcu_drum_cycles WHERE cycle_id LIKE %s AND cycle_id != %s",
            (GOLDEN_CANDIDATE_PATTERN, selected_cycle_id),
        )
        to_delete_count = cur.fetchone()[0]
        print(f'Non-selected golden-candidate cycles to delete: {to_delete_count}')
        if to_delete_count == 0:
            print('Nothing to do - already down to a single reference.')
            return

        cur.execute(
            "SELECT count(*) FROM dcu_drum_cycles WHERE cycle_id LIKE %s AND cycle_id = %s",
            (GOLDEN_CANDIDATE_PATTERN, selected_cycle_id),
        )
        if cur.fetchone()[0] != 1:
            sys.exit(f"Selected cycle '{selected_cycle_id}' not found (or not uniquely found) in dcu_drum_cycles - refusing to run.")

        print('\n=== Deleting non-selected golden candidates (FK-safe order) ===')
        cur.execute(
            "DELETE FROM dcu_ml_predictions WHERE cycle_id LIKE %s AND cycle_id != %s",
            (GOLDEN_CANDIDATE_PATTERN, selected_cycle_id),
        )
        print(f'  dcu_ml_predictions: {cur.rowcount} deleted')
        cur.execute(
            "DELETE FROM dcu_telemetry WHERE cycle_id LIKE %s AND cycle_id != %s",
            (GOLDEN_CANDIDATE_PATTERN, selected_cycle_id),
        )
        print(f'  dcu_telemetry: {cur.rowcount} deleted')
        cur.execute(
            "DELETE FROM dcu_lab_results WHERE cycle_id LIKE %s AND cycle_id != %s",
            (GOLDEN_CANDIDATE_PATTERN, selected_cycle_id),
        )
        print(f'  dcu_lab_results: {cur.rowcount} deleted')
        cur.execute(
            "DELETE FROM dcu_drum_cycles WHERE cycle_id LIKE %s AND cycle_id != %s",
            (GOLDEN_CANDIDATE_PATTERN, selected_cycle_id),
        )
        print(f'  dcu_drum_cycles: {cur.rowcount} deleted')
        conn.commit()

        cur.execute("SELECT count(*) FROM dcu_drum_cycles WHERE cycle_id LIKE %s", (GOLDEN_CANDIDATE_PATTERN,))
        remaining = cur.fetchone()[0]
        cur.execute('SELECT count(*) FROM dcu_golden_cycle')
        golden_rows = cur.fetchone()[0]
        print(f'\nRemaining golden-candidate cycles: {remaining} (expect 1: {selected_cycle_id})')
        print(f'dcu_golden_cycle rows (untouched): {golden_rows} (expect 1)')
        if remaining != 1 or golden_rows != 1:
            sys.exit('FAILED post-check - remaining counts are not what was expected.')
        print('OK: single Golden Cycle reference retained, dcu_golden_cycle untouched.')


if __name__ == '__main__':
    main()
