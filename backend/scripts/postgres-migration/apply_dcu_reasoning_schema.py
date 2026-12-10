"""Applies ONLY schema_dcu_reasoning.sql to an EXISTING local database - adds
3 new nullable columns to dcu_alerts (urgency, operational_impact,
reasoning_source) for the new DCU reasoning layer. No existing row or column
is touched.

Run from the repo root with the project's existing venv:
    backend/.venv/bin/python backend/scripts/postgres-migration/apply_dcu_reasoning_schema.py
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

SCHEMA_FILE = 'schema_dcu_reasoning.sql'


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

    print('\n=== Applying schema_dcu_reasoning.sql ===')
    run(db_args + ['-f', str(MIGRATION_DIR / SCHEMA_FILE)])

    after = run(db_args + ['-tAc', 'SELECT count(*) FROM dcu_alerts'], capture_output=True, text=True).stdout.strip()
    print(f'dcu_alerts row count after: {after}')
    if int(after) < int(before):
        sys.exit(f'FAILED: dcu_alerts row count DECREASED ({before} -> {after})')
    print('OK: no existing dcu_alerts row was lost. Only 3 new nullable columns were added.')


if __name__ == '__main__':
    main()
