-- DCU: simulated coke-quality lab results, one row per completed drum cycle.
-- Independent of Pharma's tables. POC-level: illustrative simulated lab
-- values, not real assay results - see backend/app/dcu/registry.py.

BEGIN;

CREATE TABLE IF NOT EXISTS dcu_lab_results (
    id            bigserial PRIMARY KEY,
    cycle_id      text NOT NULL REFERENCES dcu_drum_cycles (cycle_id),
    drum_id       text NOT NULL CHECK (drum_id IN ('DRUM-A', 'DRUM-B')),
    measured_at   timestamptz NOT NULL,
    sulphur_pct   double precision NOT NULL,
    metals_ppm    double precision NOT NULL,
    vcm_pct       double precision NOT NULL,
    moisture_pct  double precision NOT NULL,
    off_spec      boolean NOT NULL
);

CREATE INDEX IF NOT EXISTS idx_dcu_lab_results_cycle ON dcu_lab_results (cycle_id);

COMMIT;
