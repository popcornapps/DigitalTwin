-- DCU: its own alerts table - deliberately NOT shared with Pharma's `alerts`
-- table, even though that table's schema is generic enough to support it.
-- Field-for-field match to backend/app/dcu/models.py's DcuAlert dataclass.

BEGIN;

CREATE TABLE IF NOT EXISTS dcu_alerts (
    alert_id                     text PRIMARY KEY,
    entity_id                    text NOT NULL,  -- 'FURNACE-01' | 'FRACTIONATOR-01' | 'DRUM-A' | 'DRUM-B'
    -- One of the 12 parameter keys (threshold-band alerts) or one of the 6
    -- fault-class names (ML-classifier alerts) - no collision between the
    -- two key spaces, disambiguated by `source` (same pattern Pharma's
    -- alerts.parameter/source pair already uses).
    parameter                    text NOT NULL,
    source                       text NOT NULL CHECK (source IN ('dcu_parameter', 'dcu_ml_classifier')),
    trigger_type                 text NOT NULL CHECK (trigger_type IN ('current', 'predicted')),
    severity                     text NOT NULL CHECK (severity IN ('Warning', 'Critical')),
    detected_at_elapsed_minutes  integer NOT NULL,
    created_at                   timestamptz NOT NULL,
    observation                  text NOT NULL,
    predicted_observation        text,
    time_to_breach_minutes       double precision,
    confidence                   text CHECK (confidence IN ('High', 'Medium', 'Low') OR confidence IS NULL),
    likely_root_cause            text,
    recommended_action           text,
    status                       text NOT NULL CHECK (status IN ('Open', 'Resolved')),
    resolved_at_elapsed_minutes  integer,
    resolved_at                  timestamptz,
    human_decision                text CHECK (human_decision IN ('Acknowledged', 'Rejected') OR human_decision IS NULL),
    human_decision_at             timestamptz,
    decided_by                    text
);

CREATE INDEX IF NOT EXISTS idx_dcu_alerts_entity ON dcu_alerts (entity_id);
CREATE INDEX IF NOT EXISTS idx_dcu_alerts_status ON dcu_alerts (status);
CREATE INDEX IF NOT EXISTS idx_dcu_alerts_created_at ON dcu_alerts (created_at DESC);
CREATE UNIQUE INDEX IF NOT EXISTS idx_dcu_alerts_one_open ON dcu_alerts (entity_id, parameter) WHERE status = 'Open';

COMMIT;
