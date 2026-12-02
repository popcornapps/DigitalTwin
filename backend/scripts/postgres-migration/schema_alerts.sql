-- PharmaTwin: alerts table - replaces data/live_alerts_store.json.
--
-- Unlike the 7 historical/ML tables (read-only reference data, loaded once
-- at startup), this is genuinely mutable runtime state: created/updated on
-- every live-batch tick, read by the AI Review Desk poll every 3s. That's
-- exactly the profile a JSON file handles badly (full-file rewrite per
-- write, linear scan per lookup, no atomic writes) and Postgres handles
-- natively (single-row UPSERT, indexed lookup, real transactions) - so no
-- retention cap is needed here the way one was on the JSON file.
--
-- Field-for-field match to backend/app/live/models.py's DeviationAlert
-- dataclass and backend/app/schemas/alert.py's DeviationAlertOut.

BEGIN;

CREATE TABLE IF NOT EXISTS alerts (
    alert_id                              text PRIMARY KEY,
    running_batch_id                      text NOT NULL,  -- no FK: running batches are in-memory/ephemeral by design
    plant                                 text NOT NULL,
    parameter                             text NOT NULL,
    -- Which agent produced this alert. 'process_parameter' rows use
    -- `parameter` for one of the 4 process parameter keys (temperature,
    -- process_pressure, flow_rate, agitator_rpm); 'kpi_prediction' rows
    -- reuse the same column for one of the 5 KPI keys (yield_pct,
    -- quality_score_pct, sec_kwh_per_kg, oee_pct, total_energy_kwh) - no
    -- key-space collision between the two, so one column safely serves both.
    source                                text NOT NULL DEFAULT 'process_parameter' CHECK (source IN ('process_parameter', 'kpi_prediction')),
    trigger_type                          text NOT NULL CHECK (trigger_type IN ('current', 'predicted', 'both')),
    severity                              text NOT NULL CHECK (severity IN ('Warning', 'Critical')),
    detected_at_elapsed_minutes           integer NOT NULL,
    created_at                            timestamptz NOT NULL,
    observation                           text NOT NULL,
    predicted_observation                 text,
    time_to_breach_minutes                double precision,
    confidence                            text CHECK (confidence IN ('High', 'Medium', 'Low') OR confidence IS NULL),
    likely_root_cause                     text,
    recommended_action                    text,
    status                                text NOT NULL CHECK (status IN ('Open', 'Resolved')),
    resolved_at_elapsed_minutes           integer,
    resolved_at                           timestamptz,
    alert_summary                         text,
    trigger_explanation                   text,
    urgency                               text,
    operational_impact                    text,
    root_cause_confidence_pct             integer CHECK (root_cause_confidence_pct BETWEEN 0 AND 100 OR root_cause_confidence_pct IS NULL),
    root_cause_confidence_level           text,
    root_cause_confidence_explanation     text,
    recommendation_confidence_pct         integer CHECK (recommendation_confidence_pct BETWEEN 0 AND 100 OR recommendation_confidence_pct IS NULL),
    recommendation_confidence_level       text,
    recommendation_confidence_explanation text,
    reasoning_source                      text CHECK (reasoning_source IN ('static', 'llm') OR reasoning_source IS NULL),
    human_decision                        text CHECK (human_decision IN ('Acknowledged', 'Rejected') OR human_decision IS NULL),
    human_decision_at                     timestamptz,
    decided_by                            text,  -- operator identity for the audit trail (also added via lazy ALTER in alert_registry._ensure_columns)
    -- Internal cache key for the LLM re-reasoning skip check (trigger_type,
    -- severity, top root-cause candidate) - never serialized to the API,
    -- but must persist across restarts for that check to work correctly.
    reasoning_fingerprint                 jsonb
);

CREATE INDEX IF NOT EXISTS idx_alerts_running_batch ON alerts (running_batch_id);
CREATE INDEX IF NOT EXISTS idx_alerts_status ON alerts (status);
CREATE INDEX IF NOT EXISTS idx_alerts_created_at ON alerts (created_at DESC);
-- Matches _find_open's exact lookup pattern (one open alert per batch+parameter).
CREATE INDEX IF NOT EXISTS idx_alerts_open_lookup ON alerts (running_batch_id, parameter, status);
-- Hard guarantee of AT MOST ONE 'Open' alert per (running_batch_id, parameter):
-- enforces at the DB level what _find_open assumes, closing the create/update
-- race window (find_open -> await LLM -> insert) against duplicate open rows.
-- Partial so Resolved history is unaffected. AlertRegistry._insert tolerates
-- the conflict (the concurrent writer's open row wins; next tick updates it).
CREATE UNIQUE INDEX IF NOT EXISTS idx_alerts_one_open ON alerts (running_batch_id, parameter) WHERE status = 'Open';

COMMIT;
