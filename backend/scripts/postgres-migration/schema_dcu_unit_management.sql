-- Supports dynamically creating/deleting DCU units at runtime (Settings
-- page), mirroring Pharma's running-batch creation. Two pieces:
--
-- 1. dcu_units: records which units exist and whether each was auto-seeded
--    at process startup (protected from deletion) or manually created by a
--    user (deletable). app.dcu.registry.DcuRegistry.seed_defaults() reads
--    this table to restore any manually-created units across a backend
--    restart - without it, a manually-created unit would silently vanish
--    the next time the server restarts, since config.DCU_UNIT_IDS only ever
--    lists the original 2.
--
-- 2. dcu_alerts.unit_id: alerts previously had no first-class way to say
--    which DCU they belong to - only entity_id ('DCU-1-FURNACE-01'), which
--    is ambiguous once a UI strips the unit prefix for display (furnace/
--    fractionator alerts have no drum-letter to fall back on, unlike
--    drums). Backfilled from entity_id for existing rows.

BEGIN;

CREATE TABLE IF NOT EXISTS dcu_units (
    unit_id     text PRIMARY KEY,
    source      text NOT NULL CHECK (source IN ('auto', 'manual')),
    created_at  timestamptz NOT NULL
);

-- Seeds the 2 units that exist today as 'auto' so seed_defaults() has a
-- complete picture of every unit (auto + manual) from one source of truth
-- going forward - idempotent, never overwrites an existing row.
INSERT INTO dcu_units (unit_id, source, created_at) VALUES
    ('DCU-1', 'auto', now()),
    ('DCU-2', 'auto', now())
ON CONFLICT (unit_id) DO NOTHING;

ALTER TABLE dcu_alerts ADD COLUMN IF NOT EXISTS unit_id text;

UPDATE dcu_alerts
SET unit_id = regexp_replace(entity_id, '-(FURNACE-01|FRACTIONATOR-01|DRUM-A|DRUM-B)$', '')
WHERE unit_id IS NULL;

CREATE INDEX IF NOT EXISTS idx_dcu_alerts_unit ON dcu_alerts (unit_id);

COMMIT;
