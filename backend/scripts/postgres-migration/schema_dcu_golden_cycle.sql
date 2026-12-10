-- DCU: the automatically-selected best-performing historical drum cycle,
-- used as the Golden Cycle Reference Profile page's data source. Entirely
-- separate from the live no-fault 'golden context' used for alerting/trend
-- overlays (app.dcu.registry.get_golden_context) - that stays a live
-- synthetic baseline; this is a real, stored, selected cycle picked by
-- comparing many generated candidates. See
-- backend/scripts/dcu/generate-golden-cycle/generate_dcu_golden_cycle.py.
--
-- Single-row table (one cycle selected at a time, plant-wide) - re-running
-- the generator clears and replaces this row, it does not accumulate
-- history. KPIs are stored here (not recomputed from dcu_telemetry on every
-- read) because dcu_telemetry has no phase column, so there is no reliable
-- way to re-derive which rows were 'filling' phase after the fact - these
-- values are computed once, at generation time, while the simulator still
-- knows its own phase boundaries.

BEGIN;

CREATE TABLE IF NOT EXISTS dcu_golden_cycle (
    id                        bigserial PRIMARY KEY,
    cycle_id                  text NOT NULL REFERENCES dcu_drum_cycles (cycle_id),
    selected_at               timestamptz NOT NULL,
    fresh_feed_throughput_tph double precision NOT NULL,
    coke_yield_pct            double precision NOT NULL,
    drum_cycle_time_hours     double precision NOT NULL,
    drum_utilization_pct      double precision NOT NULL,
    furnace_efficiency_pct    double precision NOT NULL,
    coke_off_spec_rate_pct    double precision NOT NULL,
    filling_start_minute      integer NOT NULL,
    filling_end_minute        integer NOT NULL,
    score                     double precision NOT NULL,
    score_breakdown           jsonb NOT NULL,
    phase_boundaries          jsonb
);

-- Fixes a pre-existing bug found while building this feature: this CHECK was
-- never updated when DCU moved to unit-prefixed drum ids (dcu_drum_cycles/
-- dcu_kpi_history were - see apply_dcu_multi_unit_migration.py - this table
-- was missed). Harmless today since the table is empty, but blocks both this
-- feature's inserts and any real completed cycle's lab result once one
-- occurs live.
ALTER TABLE dcu_lab_results DROP CONSTRAINT IF EXISTS dcu_lab_results_drum_id_check;
ALTER TABLE dcu_lab_results ADD CONSTRAINT dcu_lab_results_drum_id_check CHECK (drum_id ~ '-DRUM-[AB]$');

COMMIT;
