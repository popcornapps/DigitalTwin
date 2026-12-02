-- Parameter config rows for the 8 support parameters added in
-- scripts/generate-support-parameters/generate_support_parameters.py
-- (schema_support_timeseries.sql creates the timeseries table these
-- describe, but never seeds the `parameters` table itself - nothing else in
-- the codebase does either). Without these rows, app.state.load() crashes
-- at startup with a KeyError looking up e.g. 'Inlet Air Humidity' in the
-- parameters table, since AppState expects all 12 process parameters to
-- have a config row, not just the original 4.
--
-- Values copied once from the live production `parameters` table
-- (digitaltwin-pg) on 2026-12-02 - captured here so a future fresh database
-- never again depends on having production access to recover them.
--
-- Safe to re-run: skips any parameter name that already exists.
INSERT INTO parameters (parameter, unit, golden_target, lower_limit, upper_limit)
VALUES
    ('AHU Damper Position', '%', 55, 40, 70),
    ('Chamber Differential Pressure', 'mbar', 15, 5, 25),
    ('Compressed Air Pressure', 'bar', 6, 5, 7),
    ('Exhaust Air Temperature', '°C', 49, 35, 60),
    ('Filter Differential Pressure', 'mbar', 10, 3, 20),
    ('Inlet Air Humidity', '%RH', 20, 15, 30),
    ('Product Bed Temperature', '°C', 48, 38, 60),
    ('Shaker Vibration Frequency', 'Hz', 5, 0, 10)
ON CONFLICT (parameter) DO NOTHING;
