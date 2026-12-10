-- DCU: adds phase_boundaries to dcu_golden_cycle so the golden cycle's full
-- phase timeline (not just filling_start/end) is available for phase-
-- relative reference lookups shared across Process Monitoring, alerts, KPI
-- comparisons, and AI explanations (app.dcu.golden_reference). Stores the
-- same 6-key boundary dict DrumCycleSimulator._build_phase_boundaries()
-- already produces at generation time (warm_up_end, filling_end,
-- steam_out_end, cooling_end, decoking_end, inspection_end) - see
-- generate_dcu_golden_cycle.py, which now persists it directly for any
-- future regeneration.

BEGIN;

ALTER TABLE dcu_golden_cycle ADD COLUMN IF NOT EXISTS phase_boundaries jsonb;

COMMIT;
