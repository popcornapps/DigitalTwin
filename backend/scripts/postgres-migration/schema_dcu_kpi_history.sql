-- DCU: periodic KPI snapshots. Independent of Pharma's batch_kpis table.
-- POC-level: see backend/app/dcu/kpi_service.py for the (simplified,
-- documented) formulas behind each column.

BEGIN;

CREATE TABLE IF NOT EXISTS dcu_kpi_history (
    id                        bigserial PRIMARY KEY,
    computed_at               timestamptz NOT NULL,
    period_type               text NOT NULL CHECK (period_type IN ('live_tick', 'cycle')),
    -- NULL on the whole-plant row (every unit combined); set, with drum_id
    -- NULL, on a per-unit row; set on BOTH for a per-drum row. See
    -- app.dcu.kpi_service.persist_snapshot's own comment on this 3-level
    -- shape.
    unit_id                   text,
    drum_id                   text CHECK (drum_id ~ '-DRUM-[AB]$' OR drum_id IS NULL),
    fresh_feed_throughput_tph double precision,
    coke_yield_pct            double precision,
    drum_cycle_time_hours     double precision,
    drum_utilization_pct      double precision,
    furnace_efficiency_pct    double precision,
    coke_off_spec_rate_pct    double precision
);

CREATE INDEX IF NOT EXISTS idx_dcu_kpi_history_computed_at ON dcu_kpi_history (computed_at DESC);

COMMIT;
