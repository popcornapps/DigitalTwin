-- DCU: widens dcu_alerts' source/trigger_type CHECK constraints so
-- predictive alerts can be recorded - see app/dcu/alert_service.py's
-- sync_parameter (now also checks the Parameter Prediction model's
-- forecast, trigger_type can be 'both') and new sync_kpi_prediction
-- (source 'dcu_kpi_prediction', from the KPI Prediction model). Both
-- existing values stay valid - purely additive, no existing row affected.

BEGIN;

ALTER TABLE dcu_alerts DROP CONSTRAINT IF EXISTS dcu_alerts_source_check;
ALTER TABLE dcu_alerts ADD CONSTRAINT dcu_alerts_source_check
    CHECK (source IN ('dcu_parameter', 'dcu_ml_classifier', 'dcu_kpi_prediction'));

ALTER TABLE dcu_alerts DROP CONSTRAINT IF EXISTS dcu_alerts_trigger_type_check;
ALTER TABLE dcu_alerts ADD CONSTRAINT dcu_alerts_trigger_type_check
    CHECK (trigger_type IN ('current', 'predicted', 'both'));

COMMIT;
