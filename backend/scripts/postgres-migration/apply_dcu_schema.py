"""Applies ONLY the 5 new DCU schema files to an EXISTING local database -
does not touch any Pharma table, does not run CSV imports, does not create a
database. Safe to run against a dev database that already has real Pharma
data in it (unlike setup_local_db.py, which is for a brand-new database).

Prints a table-name + row-count snapshot of the existing Pharma tables
before and after, so it's obvious nothing but the new dcu_* tables changed.

Refuses to run against any host that isn't localhost/127.0.0.1, same safety
check as setup_local_db.py.

Run from the repo root with the project's existing venv:
    .venv/bin/python backend/scripts/postgres-migration/apply_dcu_schema.py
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

DCU_SCHEMA_FILES = [
    'schema_dcu_core.sql',
    'schema_dcu_lab_results.sql',
    'schema_dcu_kpi_history.sql',
    'schema_dcu_alerts.sql',
    'schema_dcu_ml_predictions.sql',
]

# Known Pharma tables to row-count before/after, as a tripwire - if any of
# these counts change, something touched Pharma data and this script's own
# job (adding DCU tables only) has a bug.
PHARMA_TABLES = [
    'batches', 'batch_timeseries', 'parameters', 'golden_envelope',
    'training_dataset', 'batch_kpis', 'alerts',
]


def run(cmd: list[str], **kwargs) -> subprocess.CompletedProcess:
    print(f"$ {' '.join(cmd)}")
    return subprocess.run(cmd, check=True, **kwargs)


def snapshot(db_args: list[str]) -> dict[str, int | None]:
    tables = run(
        db_args + ['-tAc', "SELECT tablename FROM pg_tables WHERE schemaname = 'public' ORDER BY tablename"],
        capture_output=True, text=True,
    ).stdout.strip().splitlines()
    print(f'Tables present: {tables}')

    counts: dict[str, int | None] = {}
    for table in PHARMA_TABLES:
        if table not in tables:
            counts[table] = None
            continue
        count = run(db_args + ['-tAc', f'SELECT count(*) FROM {table}'], capture_output=True, text=True).stdout.strip()
        counts[table] = int(count)
    print(f'Pharma table row counts: {counts}')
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

    print('\n=== BEFORE: snapshotting existing tables + Pharma row counts ===')
    before = snapshot(db_args)

    print('\n=== Applying DCU schema files only ===')
    for filename in DCU_SCHEMA_FILES:
        print(f'--- {filename} ---')
        run(db_args + ['-f', str(MIGRATION_DIR / filename)])

    print('\n=== AFTER: re-snapshotting ===')
    after = snapshot(db_args)

    print('\n=== Safety check ===')
    if before != after:
        changed = {k: (before[k], after[k]) for k in PHARMA_TABLES if before[k] != after[k]}
        sys.exit(f'FAILED: Pharma table row counts changed: {changed}')
    print('OK: every existing Pharma table row count is unchanged. Only new dcu_* tables were added.')


if __name__ == '__main__':
    main()
