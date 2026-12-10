-- DCU: persists each completed drum cycle's own 'filling' phase window
-- (elapsed-minute start/end), so Drum Utilization can be computed directly
-- from dcu_drum_cycles - same pattern as fresh_feed_processed_tons/
-- coke_produced_tons (a fact computed once at completion and stored on the
-- cycle row, never re-derived from dcu_telemetry afterwards).
--
-- Fixes a bug: kpi_service._utilization_from_cycle_ids previously queried a
-- `phase` column on dcu_telemetry that was never added to that table,
-- raising UndefinedColumn for any completed cycle. Nullable/backward
-- compatible - existing rows simply have no filling window recorded and are
-- excluded from the utilization average (never error, never a fabricated
-- value), until app.dcu.registry starts populating it for newly-completed
-- cycles.

BEGIN;

ALTER TABLE dcu_drum_cycles ADD COLUMN IF NOT EXISTS filling_start_minute integer;
ALTER TABLE dcu_drum_cycles ADD COLUMN IF NOT EXISTS filling_end_minute integer;

COMMIT;
