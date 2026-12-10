"""Migrates the DCU tables for multiple coker units (config.DCU_UNIT_IDS) -
adds a `unit_id` column to dcu_drum_cycles/dcu_kpi_history, relaxes the old
single-unit drum_id CHECK constraints to a pattern match, and clears the
handful of DCU operational tables that held entity IDs under the old,
unprefixed scheme ('DRUM-A') incompatible with the new one ('DCU-1-DRUM-A').

Does NOT touch dcu_fault_training_dataset (the ML training data) or any
Pharma table - only re-applies the before/after Pharma row-count safety
check from apply_dcu_schema.py.

Run from the repo root:
    backend/.venv/bin/python backend/scripts/postgres-migration/apply_dcu_multi_unit_migration.py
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

PHARMA_TABLES = ['batches', 'batch_timeseries', 'parameters', 'golden_envelope', 'training_dataset', 'batch_kpis', 'alerts']

# These held entity IDs under the pre-multi-unit scheme - cleared so no
# unit-less row lingers alongside the new unit-prefixed ones. Deliberately
# excludes dcu_fault_training_dataset (the ML training data, untouched).
DCU_OPERATIONAL_TABLES_TO_CLEAR = [
    'dcu_ml_predictions', 'dcu_lab_results', 'dcu_alerts', 'dcu_telemetry', 'dcu_kpi_history', 'dcu_drum_cycles',
]

ALTER_STATEMENTS = [
    "ALTER TABLE dcu_drum_cycles DROP CONSTRAINT IF EXISTS dcu_drum_cycles_drum_id_check",
    "ALTER TABLE dcu_drum_cycles ADD CONSTRAINT dcu_drum_cycles_drum_id_check CHECK (drum_id ~ '-DRUM-[AB]$')",
    "ALTER TABLE dcu_drum_cycles ADD COLUMN IF NOT EXISTS unit_id text",
    "ALTER TABLE dcu_kpi_history ADD COLUMN IF NOT EXISTS unit_id text",
    "ALTER TABLE dcu_kpi_history DROP CONSTRAINT IF EXISTS dcu_kpi_history_drum_id_check",
    "ALTER TABLE dcu_kpi_history ADD CONSTRAINT dcu_kpi_history_drum_id_check CHECK (drum_id ~ '-DRUM-[AB]$' OR drum_id IS NULL)",
]


def run(cmd: list[str], **kwargs) -> subprocess.CompletedProcess:
    print(f"$ {' '.join(cmd)}")
    return subprocess.run(cmd, check=True, **kwargs)


def snapshot(db_args: list[str]) -> dict[str, int | None]:
    counts: dict[str, int | None] = {}
    for table in PHARMA_TABLES:
        count = run(db_args + ['-tAc', f'SELECT count(*) FROM {table}'], capture_output=True, text=True).stdout.strip()
        counts[table] = int(count)
    print(f'Pharma table row counts: {counts}')
    return counts


def main() -> None:
    if not DATABASE_URL:
        sys.exit('DATABASE_URL not set - add it to backend/.env first.')
    parsed = urlparse(DATABASE_URL)
    if parsed.hostname not in ('localhost', '127.0.0.1'):
        sys.exit(f"DATABASE_URL points at '{parsed.hostname}', not localhost - refusing to run.")

    db_name = parsed.path.lstrip('/')
    user = parsed.username or os.environ.get('USER', '')
    host, port = parsed.hostname, str(parsed.port or 5432)
    db_args = ['psql', '-h', host, '-p', port, '-U', user, '-d', db_name, '-v', 'ON_ERROR_STOP=1']

    print('\n=== BEFORE: snapshotting Pharma row counts ===')
    before = snapshot(db_args)

    print('\n=== Clearing old-scheme DCU operational tables (not dcu_fault_training_dataset, not Pharma) ===')
    for table in DCU_OPERATIONAL_TABLES_TO_CLEAR:
        run(db_args + ['-c', f'DELETE FROM {table}'])

    print('\n=== Applying ALTER TABLE statements ===')
    for statement in ALTER_STATEMENTS:
        run(db_args + ['-c', statement])

    print('\n=== AFTER: re-snapshotting Pharma row counts ===')
    after = snapshot(db_args)

    print('\n=== Safety check ===')
    if before != after:
        changed = {k: (before[k], after[k]) for k in PHARMA_TABLES if before[k] != after[k]}
        sys.exit(f'FAILED: Pharma table row counts changed: {changed}')
    print('OK: every Pharma table row count is unchanged.')


if __name__ == '__main__':
    main()
