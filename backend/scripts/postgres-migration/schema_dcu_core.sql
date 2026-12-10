-- DCU (Delayed Coker Unit): drum cycles + telemetry.
--
-- Fully independent from Pharma's batches/batch_timeseries tables - no
-- foreign keys into them, no shared columns, no shared code reads both.
-- POC-level: illustrative simulated data only, not real refinery operating
-- data (see backend/app/dcu/simulator.py).

BEGIN;

CREATE TABLE IF NOT EXISTS dcu_drum_cycles (
    cycle_id                  text PRIMARY KEY,
    -- Unit-prefixed, e.g. 'DCU-1-DRUM-A' - see app.dcu.registry's
    -- drum_ids()/unit_of() helpers. A regex rather than an enum IN(...)
    -- check since the unit prefix is open-ended (config.DCU_UNIT_IDS).
    drum_id                   text NOT NULL CHECK (drum_id ~ '-DRUM-[AB]$'),
    unit_id                   text NOT NULL,
    cycle_number              integer NOT NULL,
    phase                     text NOT NULL,
    status                    text NOT NULL CHECK (status IN ('Running', 'Completed')),
    started_at                timestamptz NOT NULL,
    completed_at              timestamptz,
    target_duration_minutes   integer NOT NULL,
    elapsed_minutes           integer NOT NULL DEFAULT 0,
    -- The two simulated mass quantities the Coke Yield KPI divides - see
    -- app.dcu.kpi_service. Populated when the cycle completes.
    fresh_feed_processed_tons double precision,
    coke_produced_tons        double precision,
    -- Ground truth for which fault mode (if any) the simulator injected into
    -- this cycle - 'Normal' if none. Used to label training data and to spot
    -- check the live ML classifier's predictions against; the classifier
    -- itself never reads this column.
    fault_label                text
);

CREATE INDEX IF NOT EXISTS idx_dcu_drum_cycles_drum ON dcu_drum_cycles (drum_id, started_at DESC);

-- One row per reading. entity_id is unit-prefixed, e.g.
-- 'DCU-1-FURNACE-01' | 'DCU-1-FRACTIONATOR-01' | 'DCU-1-DRUM-A' |
-- 'DCU-1-DRUM-B'; cycle_id is set only for drum rows (NULL for the
-- continuous Furnace/Fractionator entities, which have no cycle concept).
-- Columns are nullable because no single entity populates all 12 - see the
-- parameter-to-entity mapping in app.dcu.models.
CREATE TABLE IF NOT EXISTS dcu_telemetry (
    id                         bigserial PRIMARY KEY,
    entity_id                  text NOT NULL,
    cycle_id                   text REFERENCES dcu_drum_cycles (cycle_id),
    elapsed_minutes            integer NOT NULL,
    recorded_at                timestamptz NOT NULL,
    furnace_inlet_temp         double precision,
    furnace_outlet_temp        double precision,
    furnace_tube_skin_temp     double precision,
    furnace_feed_flow_rate     double precision,
    fuel_gas_flow_rate         double precision,
    feed_ccr                   double precision,
    feed_sulphur_content       double precision,
    fractionator_bottoms_temp  double precision,
    drum_pressure              double precision,
    drum_vapor_outlet_temp     double precision,
    drum_skin_temp             double precision,
    drum_fill_level            double precision
);

CREATE INDEX IF NOT EXISTS idx_dcu_telemetry_entity ON dcu_telemetry (entity_id, elapsed_minutes DESC);
CREATE INDEX IF NOT EXISTS idx_dcu_telemetry_cycle ON dcu_telemetry (cycle_id);

COMMIT;
