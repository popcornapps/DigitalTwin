-- DCU: adds the 3 columns the new reasoning layer (app/dcu/dcu_llm_agent.py)
-- needs to store its output - urgency/operational_impact are new fields,
-- reasoning_source ('static'|'llm') is the honest record of which path
-- actually produced likely_root_cause/recommended_action/urgency/
-- operational_impact for a given alert (never guessed from the UI side).
-- Purely additive - all 3 nullable, no existing row touched, no existing
-- column changed.

BEGIN;

ALTER TABLE dcu_alerts ADD COLUMN IF NOT EXISTS urgency text;
ALTER TABLE dcu_alerts ADD COLUMN IF NOT EXISTS operational_impact text;
ALTER TABLE dcu_alerts ADD COLUMN IF NOT EXISTS reasoning_source text;

ALTER TABLE dcu_alerts DROP CONSTRAINT IF EXISTS dcu_alerts_urgency_check;
ALTER TABLE dcu_alerts ADD CONSTRAINT dcu_alerts_urgency_check
    CHECK (urgency IN ('Immediate Action Required', 'Action Recommended Soon', 'Monitor Closely', 'Informational Only') OR urgency IS NULL);

ALTER TABLE dcu_alerts DROP CONSTRAINT IF EXISTS dcu_alerts_reasoning_source_check;
ALTER TABLE dcu_alerts ADD CONSTRAINT dcu_alerts_reasoning_source_check
    CHECK (reasoning_source IN ('static', 'llm') OR reasoning_source IS NULL);

COMMIT;
