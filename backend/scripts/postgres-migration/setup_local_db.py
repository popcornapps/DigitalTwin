"""One-command setup for a FRESH local Postgres database - creates the
database, applies every schema file, loads the starter CSV data, seeds the
support-parameter config rows, and generates the 8 support parameters'
synthetic timeseries + golden envelope extension.

This replaces what was previously a ~6-step manual process (reconstructed
once, the hard way, when switching this project's local dev DB away from
sharing production's database - see backend/.env's own comment on
DATABASE_URL for why that sharing was a problem in the first place).

Assumes `psql`/`createdb` (the standard Postgres CLI tools) are on PATH, and
that DATABASE_URL in backend/.env already points at the LOCAL database you
want created (not production - this script refuses to run against any host
that isn't localhost/127.0.0.1, as a safety check).

Does NOT touch training_dataset_12param or retrain the model - that table
is currently unused by the live app, and refilling it means re-running
train_random_forest_12param.py, which also replaces the live model file as
a side effect. Deliberately left as a separate, explicit step - see that
script's own docstring.

Run from the repo root with the project's existing venv:
    .venv/bin/python backend/scripts/postgres-migration/setup_local_db.py
"""
import os
import subprocess
import sys
from pathlib import Path
from urllib.parse import urlparse

from dotenv import load_dotenv

BACKEND_ROOT = Path(__file__).resolve().parents[2]
MIGRATION_DIR = Path(__file__).resolve().parent

load_dotenv(BACKEND_ROOT / '.env')
DATABASE_URL = os.environ.get('DATABASE_URL')

# Order matters: schema.sql creates `batches`, which every other schema file
# has a foreign key into.
SCHEMA_FILES = [
    'schema.sql',
    'schema_alerts.sql',
    'schema_support_timeseries.sql',
    'schema_synthetic_kpi_golden_final.sql',
    'schema_synthetic_kpi_training_dataset_12param.sql',
    'schema_training_dataset_12param.sql',
    # DCU (Delayed Coker Unit): fully independent tables, no FKs into any of
    # the Pharma tables above - see backend/app/dcu/ and its own schema
    # files' header comments. schema_dcu_core.sql first since the other DCU
    # files FK into dcu_drum_cycles.
    'schema_dcu_core.sql',
    'schema_dcu_lab_results.sql',
    'schema_dcu_kpi_history.sql',
    'schema_dcu_alerts.sql',
    'schema_dcu_ml_predictions.sql',
]


def run(cmd: list[str], **kwargs) -> None:
    print(f"$ {' '.join(cmd)}")
    subprocess.run(cmd, check=True, **kwargs)


def main() -> None:
    if not DATABASE_URL:
        sys.exit('DATABASE_URL not set - add it to backend/.env first.')

    parsed = urlparse(DATABASE_URL)
    if parsed.hostname not in ('localhost', '127.0.0.1'):
        sys.exit(
            f"DATABASE_URL points at '{parsed.hostname}', not localhost - refusing to run. "
            'This script is for setting up a fresh LOCAL database only; running it against a '
            'shared/production database would TRUNCATE real data (see import_csvs.py).'
        )

    db_name = parsed.path.lstrip('/')
    user = parsed.username or os.environ.get('USER', '')
    host, port = parsed.hostname, str(parsed.port or 5432)
    psql_base = ['psql', '-h', host, '-p', port, '-U', user]

    print(f'=== Creating database {db_name!r} (skips if it already exists) ===')
    existing = subprocess.run(
        psql_base + ['-d', 'postgres', '-tAc', f"SELECT 1 FROM pg_database WHERE datname = '{db_name}'"],
        check=True, capture_output=True, text=True,
    ).stdout.strip()
    if existing == '1':
        print(f'{db_name!r} already exists - skipping creation.')
    else:
        run(psql_base + ['-d', 'postgres', '-c', f'CREATE DATABASE {db_name}'])

    db_args = psql_base + ['-d', db_name, '-v', 'ON_ERROR_STOP=1']

    print('\n=== Applying schema files ===')
    for filename in SCHEMA_FILES:
        print(f'--- {filename} ---')
        run(db_args + ['-f', str(MIGRATION_DIR / filename)])

    print('\n=== Loading starter CSV data (import_csvs.py) ===')
    run(
        [sys.executable, str(MIGRATION_DIR / 'import_csvs.py')],
        input='yes\n', text=True, cwd=BACKEND_ROOT,
    )

    print('\n=== Seeding the 8 support-parameter config rows ===')
    run(db_args + ['-f', str(MIGRATION_DIR / 'seed_support_parameter_config.sql')])

    print('\n=== Generating support-parameter timeseries (batch_support_timeseries) ===')
    run(
        [sys.executable, str(BACKEND_ROOT / 'scripts/generate-support-parameters/generate_support_parameters.py')],
        cwd=BACKEND_ROOT,
    )

    print('\n=== Extending golden_envelope for the 8 support parameters ===')
    run(
        [sys.executable, str(BACKEND_ROOT / 'scripts/generate-golden-envelope/generate_golden_envelope_support.py')],
        cwd=BACKEND_ROOT,
    )

    print('\n=== Importing legacy alerts (no-op if data/live_alerts_store.json does not exist) ===')
    run(
        [sys.executable, str(MIGRATION_DIR / 'import_alerts.py')],
        input='yes\n', text=True, cwd=BACKEND_ROOT,
    )

    print(
        '\n=== Done ===\n'
        'Your local database is ready. Note: training_dataset_12param is left empty on purpose - '
        'nothing in the live app reads it today. See scripts/train-model/train_random_forest_12param.py '
        "if you ever need it (that script ALSO retrains and replaces the live model file - run it "
        'deliberately, not as part of routine setup).'
    )


if __name__ == '__main__':
    main()
