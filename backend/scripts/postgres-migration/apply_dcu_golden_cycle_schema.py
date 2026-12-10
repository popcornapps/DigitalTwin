"""Applies ONLY schema_dcu_golden_cycle.sql to an EXISTING local database -
creates the new dcu_golden_cycle table and fixes the dcu_lab_results drum_id
CHECK constraint (see that file's own comment). Does not touch any Pharma
table, does not clear or delete any existing DCU row.

Prints a row-count snapshot of every existing dcu_* table (plus the usual
Pharma tables) before and after, so it's obvious nothing but the new table
was added and no existing row was touched - per the project's "never
proactively delete persisted data" rule.

Refuses to run against any host that isn't localhost/127.0.0.1, same safety
check as apply_dcu_schema.py / apply_dcu_multi_unit_migration.py.

Run from the repo root with the project's existing venv:
    backend/.venv/bin/python backend/scripts/postgres-migration/apply_dcu_golden_cycle_schema.py
"""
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

SCHEMA_FILE = 'schema_dcu_golden_cycle.sql'

PHARMA_TABLES = ['batches', 'batch_timeseries', 'parameters', 'golden_envelope', 'training_dataset', 'batch_kpis', 'alerts']
DCU_TABLES = [
    'dcu_drum_cycles', 'dcu_telemetry', 'dcu_lab_results', 'dcu_kpi_history', 'dcu_alerts',
    'dcu_ml_predictions', 'dcu_fault_training_dataset',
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

    print('\n=== Applying schema_dcu_golden_cycle.sql ===')
    run(db_args + ['-f', str(MIGRATION_DIR / SCHEMA_FILE)])

    print('\n=== AFTER: re-snapshotting ===')
    after = snapshot(db_args)

    print('\n=== Safety check ===')
    # dcu_golden_cycle doesn't exist in `before` (table didn't exist yet) -
    # excluded from the no-change check for that reason, not because changes
    # to it are expected to be silently allowed.
    changed = {
        k: (before[k], after[k])
        for k in PHARMA_TABLES + DCU_TABLES
        if before[k] != after[k]
    }
    if changed:
        sys.exit(f'FAILED: unexpected row-count changes: {changed}')
    print('OK: every existing table row count is unchanged. Only the new dcu_golden_cycle table was added '
          '(and the dcu_lab_results CHECK constraint was fixed).')


if __name__ == '__main__':
    main()
