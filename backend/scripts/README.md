# Offline scripts

Dev/ops tooling for building the datasets, training the models, and evaluating
them. **None of these run inside the live app** — they're run by hand. All
require `DATABASE_URL` in `backend/.env` and are run from `backend/` with the
venv active (e.g. `python scripts/<dir>/<file>.py`).

> The live app uses the **12-parameter** models. The plain (4-parameter)
> trainers/model files are **deprecated** and kept for reference only.

## Pipeline order

Postgres is the source of truth. A rough end-to-end order:

1. **`postgres-migration/`** — one-time DB setup.
   - `setup_local_db.py` — create the DB and apply the `schema*.sql` files.
   - `import_csvs.py` — load the historical reference CSVs into Postgres
     (TRUNCATE+reload; now snapshots/restores the cascade-affected 12-param
     training + support tables so they aren't wiped).
   - `verify_import.py` — sanity-check row counts.
2. **`generate-support-parameters/`** — `generate_support_parameters.py`
   derives the 8 support-parameter timeseries from the base 4. *(writes Postgres)*
3. **`generate-golden-envelope/`** — `generate_golden_envelope.py` (+ `_support`)
   compute the per-minute golden deviation envelope. *(reads + writes Postgres)*
4. **`generate-batch-kpis/`** — `generate_batch_kpis.py` recomputes batch KPIs
   to local CSVs (read-only); `update_batch_kpis_table.py --apply` pushes a
   targeted update into Postgres (dry-run by default).
5. **`generate-synthetic-kpi-data/`** — `generate_synthetic_kpi_data.py` builds
   the synthetic KPI training dataset. *(writes Postgres)*
6. **`generate-fault-signatures/`** — `generate_fault_signatures.py` builds the
   fault-signature reference JSON.
7. **`train-model/`** — `train_random_forest_12param.py` trains the deviation
   model (writes `models/*.joblib`; refuses to overwrite below an R² gate, keeps
   a `.bak`).
8. **`train-synthetic-kpi-model/`** — `train_synthetic_kpi_model_12param.py`
   trains the KPI model (same R²-gate + `.bak` behavior).
9. **`evaluate-model/`** — `evaluate_deviation_detection.py`,
   `full_evaluation_report.py`, `improve_alerting_logic.py` produce evaluation
   reports under `reports/` (read-only). Import-safe (bodies are guarded by
   `if __name__ == '__main__'`).
10. **`predict-custom/`** — `predict_custom.py`: ad-hoc manual prediction CLI
    (uses the deprecated 4-param model; dev scratch only).

## Notes

- Scripts that **TRUNCATE** a table first snapshot it to a `<table>_prev`
  backup (or, for `import_csvs.py`, snapshot+restore the cascade victims).
- `models/*.joblib` are loaded via `joblib`/pickle — only ever trusted,
  repo-produced local artifacts.
- The generation version tag and plant/product identity are centralized in
  `app/config.py` (imported by the scripts), not hardcoded per script.
