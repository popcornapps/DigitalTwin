-- DCU: training data for the KPI Prediction model (final-cycle outcome
-- forecast: Coke Yield, Drum Cycle Time, Drum Utilization, Furnace
-- Efficiency, and the two lab values - Sulphur%/VCM% - that determine Coke
-- Quality) - see
-- scripts/dcu/generate-kpi-prediction-data/generate_dcu_kpi_prediction_data.py
-- and app/dcu/ml_features.py for the shared feature-column shape (same 72
-- rolling-window stats + elapsed_minutes + phase_index Parameter Prediction
-- uses - only the targets differ).
--
-- Independent of dcu_fault_training_dataset and
-- dcu_parameter_prediction_training_dataset - no shared rows, no shared
-- code. Safe to re-run the generator (clears its own rows first).

BEGIN;

CREATE TABLE IF NOT EXISTS dcu_kpi_prediction_training_dataset (
    id bigserial PRIMARY KEY,
    source_run_id text NOT NULL,
    split text NOT NULL CHECK (split IN ('train', 'val', 'test')),
    furnace_inlet_temp_current double precision NOT NULL,
    furnace_inlet_temp_mean_30 double precision NOT NULL,
    furnace_inlet_temp_std_30 double precision NOT NULL,
    furnace_inlet_temp_min_30 double precision NOT NULL,
    furnace_inlet_temp_max_30 double precision NOT NULL,
    furnace_inlet_temp_slope_30 double precision NOT NULL,
    furnace_outlet_temp_current double precision NOT NULL,
    furnace_outlet_temp_mean_30 double precision NOT NULL,
    furnace_outlet_temp_std_30 double precision NOT NULL,
    furnace_outlet_temp_min_30 double precision NOT NULL,
    furnace_outlet_temp_max_30 double precision NOT NULL,
    furnace_outlet_temp_slope_30 double precision NOT NULL,
    furnace_tube_skin_temp_current double precision NOT NULL,
    furnace_tube_skin_temp_mean_30 double precision NOT NULL,
    furnace_tube_skin_temp_std_30 double precision NOT NULL,
    furnace_tube_skin_temp_min_30 double precision NOT NULL,
    furnace_tube_skin_temp_max_30 double precision NOT NULL,
    furnace_tube_skin_temp_slope_30 double precision NOT NULL,
    furnace_feed_flow_rate_current double precision NOT NULL,
    furnace_feed_flow_rate_mean_30 double precision NOT NULL,
    furnace_feed_flow_rate_std_30 double precision NOT NULL,
    furnace_feed_flow_rate_min_30 double precision NOT NULL,
    furnace_feed_flow_rate_max_30 double precision NOT NULL,
    furnace_feed_flow_rate_slope_30 double precision NOT NULL,
    fuel_gas_flow_rate_current double precision NOT NULL,
    fuel_gas_flow_rate_mean_30 double precision NOT NULL,
    fuel_gas_flow_rate_std_30 double precision NOT NULL,
    fuel_gas_flow_rate_min_30 double precision NOT NULL,
    fuel_gas_flow_rate_max_30 double precision NOT NULL,
    fuel_gas_flow_rate_slope_30 double precision NOT NULL,
    feed_ccr_current double precision NOT NULL,
    feed_ccr_mean_30 double precision NOT NULL,
    feed_ccr_std_30 double precision NOT NULL,
    feed_ccr_min_30 double precision NOT NULL,
    feed_ccr_max_30 double precision NOT NULL,
    feed_ccr_slope_30 double precision NOT NULL,
    feed_sulphur_content_current double precision NOT NULL,
    feed_sulphur_content_mean_30 double precision NOT NULL,
    feed_sulphur_content_std_30 double precision NOT NULL,
    feed_sulphur_content_min_30 double precision NOT NULL,
    feed_sulphur_content_max_30 double precision NOT NULL,
    feed_sulphur_content_slope_30 double precision NOT NULL,
    fractionator_bottoms_temp_current double precision NOT NULL,
    fractionator_bottoms_temp_mean_30 double precision NOT NULL,
    fractionator_bottoms_temp_std_30 double precision NOT NULL,
    fractionator_bottoms_temp_min_30 double precision NOT NULL,
    fractionator_bottoms_temp_max_30 double precision NOT NULL,
    fractionator_bottoms_temp_slope_30 double precision NOT NULL,
    drum_pressure_current double precision NOT NULL,
    drum_pressure_mean_30 double precision NOT NULL,
    drum_pressure_std_30 double precision NOT NULL,
    drum_pressure_min_30 double precision NOT NULL,
    drum_pressure_max_30 double precision NOT NULL,
    drum_pressure_slope_30 double precision NOT NULL,
    drum_vapor_outlet_temp_current double precision NOT NULL,
    drum_vapor_outlet_temp_mean_30 double precision NOT NULL,
    drum_vapor_outlet_temp_std_30 double precision NOT NULL,
    drum_vapor_outlet_temp_min_30 double precision NOT NULL,
    drum_vapor_outlet_temp_max_30 double precision NOT NULL,
    drum_vapor_outlet_temp_slope_30 double precision NOT NULL,
    drum_skin_temp_current double precision NOT NULL,
    drum_skin_temp_mean_30 double precision NOT NULL,
    drum_skin_temp_std_30 double precision NOT NULL,
    drum_skin_temp_min_30 double precision NOT NULL,
    drum_skin_temp_max_30 double precision NOT NULL,
    drum_skin_temp_slope_30 double precision NOT NULL,
    drum_fill_level_current double precision NOT NULL,
    drum_fill_level_mean_30 double precision NOT NULL,
    drum_fill_level_std_30 double precision NOT NULL,
    drum_fill_level_min_30 double precision NOT NULL,
    drum_fill_level_max_30 double precision NOT NULL,
    drum_fill_level_slope_30 double precision NOT NULL,
    elapsed_minutes integer NOT NULL,
    phase_index integer NOT NULL,
    coke_yield_pct_final double precision NOT NULL,
    drum_cycle_time_hours_final double precision NOT NULL,
    drum_utilization_pct_final double precision NOT NULL,
    furnace_efficiency_pct_final double precision NOT NULL,
    sulphur_pct_final double precision NOT NULL,
    vcm_pct_final double precision NOT NULL
);

CREATE INDEX IF NOT EXISTS idx_dcu_kpi_pred_training_run ON dcu_kpi_prediction_training_dataset (source_run_id);
CREATE INDEX IF NOT EXISTS idx_dcu_kpi_pred_training_split ON dcu_kpi_prediction_training_dataset (split);

COMMIT;
