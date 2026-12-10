"""Applies ONLY schema_dcu_unit_management.sql to an EXISTING local database -
creates the new dcu_units table (seeded with DCU-1/DCU-2 as 'auto'), and adds
a nullable `unit_id` column to dcu_alerts, backfilled from entity_id for every
existing row. No existing row is deleted; no other column is touched.

Run from the repo root with the project's existing venv:
    backend/.venv/bin/python backend/scripts/postgres-migration/apply_dcu_unit_management_schema.py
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

SCHEMA_FILE = 'schema_dcu_unit_management.sql'


def run(cmd: list[str], **kwargs) -> subprocess.CompletedProcess:
    print(f"$ {' '.join(cmd)}")
    return subprocess.run(cmd, check=True, **kwargs)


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

    before = run(db_args + ['-tAc', 'SELECT count(*) FROM dcu_alerts'], capture_output=True, text=True).stdout.strip()
    print(f'dcu_alerts row count before: {before}')

    print('\n=== Applying schema_dcu_unit_management.sql ===')
    run(db_args + ['-f', str(MIGRATION_DIR / SCHEMA_FILE)])

    after = run(db_args + ['-tAc', 'SELECT count(*) FROM dcu_alerts'], capture_output=True, text=True).stdout.strip()
    print(f'dcu_alerts row count after: {after}')
    if int(after) != int(before):
        sys.exit(f'FAILED: dcu_alerts row count changed ({before} -> {after})')

    null_unit = run(
        db_args + ['-tAc', 'SELECT count(*) FROM dcu_alerts WHERE unit_id IS NULL'], capture_output=True, text=True,
    ).stdout.strip()
    print(f'dcu_alerts rows still missing unit_id after backfill: {null_unit}')
    if int(null_unit) != 0:
        sys.exit('FAILED: some dcu_alerts rows did not get a unit_id backfilled - check entity_id formats.')

    units = run(db_args + ['-tAc', 'SELECT unit_id, source FROM dcu_units ORDER BY unit_id'], capture_output=True, text=True).stdout.strip()
    print(f'dcu_units rows: {units}')
    print('OK: dcu_units created and seeded; dcu_alerts.unit_id added and fully backfilled.')


if __name__ == '__main__':
    main()
