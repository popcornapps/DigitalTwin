"""Constants for the DCU (Delayed Coker Unit) simulator - fully independent
from app.live's pharma constants (no import between the two packages).

POC-level: every value below is an illustrative placeholder for demo
purposes, not a real refinery operating range or alarm threshold - SME
confirmation is required before any of this is used beyond this POC.
"""
import os

# Multiple independent coker trains, each with its own Furnace-01,
# Fractionator-01, Drum-A, Drum-B (entity IDs are prefixed per unit - see
# app.dcu.registry's furnace_id/fractionator_id/drum_ids helpers). One
# constant controls how many units the POC simulates.
DCU_UNIT_IDS = ('DCU-1', 'DCU-2')

# --- Parameter keys, grouped by which entity produces them (see
# app.dcu.models for why: furnace/fractionator readings are shared
# upstream/downstream infrastructure; drum readings are independent per
# drum). All 12 agreed parameters, no overlap. ---
FURNACE_PARAMETER_KEYS = (
    'furnace_inlet_temp', 'furnace_outlet_temp', 'furnace_tube_skin_temp',
    'furnace_feed_flow_rate', 'fuel_gas_flow_rate', 'feed_ccr', 'feed_sulphur_content',
)
FRACTIONATOR_PARAMETER_KEYS = ('fractionator_bottoms_temp',)
DRUM_PARAMETER_KEYS = ('drum_pressure', 'drum_vapor_outlet_temp', 'drum_skin_temp', 'drum_fill_level')
ALL_PARAMETER_KEYS = FURNACE_PARAMETER_KEYS + FRACTIONATOR_PARAMETER_KEYS + DRUM_PARAMETER_KEYS

PARAMETER_LABELS = {
    'furnace_inlet_temp': 'Furnace Inlet Temperature',
    'furnace_outlet_temp': 'Furnace Outlet Temperature',
    'furnace_tube_skin_temp': 'Furnace Tube Skin Temperature',
    'furnace_feed_flow_rate': 'Furnace Feed Flow Rate',
    'fuel_gas_flow_rate': 'Fuel Gas Flow Rate',
    'feed_ccr': 'Feed CCR',
    'feed_sulphur_content': 'Feed Sulphur Content',
    'fractionator_bottoms_temp': 'Fractionator Bottoms Temperature',
    'drum_pressure': 'Drum Pressure',
    'drum_vapor_outlet_temp': 'Drum Vapor Outlet Temperature',
    'drum_skin_temp': 'Drum Skin Temperature',
    'drum_fill_level': 'Drum Fill Level',
}

PARAMETER_UNITS = {
    'furnace_inlet_temp': '°C', 'furnace_outlet_temp': '°C', 'furnace_tube_skin_temp': '°C',
    'furnace_feed_flow_rate': 't/h', 'fuel_gas_flow_rate': 'Nm3/h',
    'feed_ccr': 'wt%', 'feed_sulphur_content': 'wt%', 'fractionator_bottoms_temp': '°C',
    'drum_pressure': 'barg', 'drum_vapor_outlet_temp': '°C', 'drum_skin_temp': '°C', 'drum_fill_level': '%',
}

# sensor | calculated | lab - shown in the UI, and drives how the simulator
# samples each parameter: lab values are resampled periodically and held
# constant between samples, not regenerated with per-tick noise like sensor
# readings (see FurnaceSimulator._lab_values_at).
PARAMETER_SOURCE_TYPE = {
    'furnace_inlet_temp': 'sensor', 'furnace_outlet_temp': 'sensor', 'furnace_tube_skin_temp': 'sensor',
    'furnace_feed_flow_rate': 'sensor', 'fuel_gas_flow_rate': 'sensor',
    'feed_ccr': 'lab', 'feed_sulphur_content': 'lab', 'fractionator_bottoms_temp': 'sensor',
    'drum_pressure': 'sensor', 'drum_vapor_outlet_temp': 'sensor', 'drum_skin_temp': 'sensor',
    'drum_fill_level': 'calculated',
}

# Illustrative tolerance band half-widths for the deterministic parameter-
# level alert check (app.dcu.alert_service) - NOT real refinery alarm
# thresholds. +/- this many units around the noiseless baseline at the same
# elapsed minute.
PARAMETER_ALERT_BAND = {
    'furnace_inlet_temp': 8.0, 'furnace_outlet_temp': 10.0, 'furnace_tube_skin_temp': 15.0,
    'furnace_feed_flow_rate': 4.0, 'fuel_gas_flow_rate': 300.0,
    'feed_ccr': 1.5, 'feed_sulphur_content': 0.3, 'fractionator_bottoms_temp': 6.0,
    'drum_pressure': 0.15, 'drum_vapor_outlet_temp': 8.0, 'drum_skin_temp': 12.0, 'drum_fill_level': 8.0,
}

# Illustrative drum-cycle phase ladder + nominal durations (minutes). Real
# coker cycles commonly run 12-24h fill + a comparable turnaround - these are
# placeholder POC durations, scaled down for a watchable demo via the speed
# profile below, not a claim about real cycle length.
NOMINAL_DRUM_PHASE_DURATIONS = {
    'warm_up': 20,
    'filling': 18 * 60,
    'steam_out': 30,
    'cooling': 4 * 60,
    'decoking': 3 * 60,
    'inspection': 60,
}

# Every new/restarted drum cycle is instantly pre-filled with this many
# minutes of history (same synchronous-loop approach as app.live.registry's
# own PREFILL_MINUTES) so Process Monitoring and the ML classifier have a
# usable window from the first read, instead of a multi-minute real-time
# wait after every cycle restart.
PREFILL_MINUTES = 30

FAULT_MODES = (
    'Normal', 'Furnace Fouling', 'Foam-over Risk', 'Abnormal Drum Cycle', 'Off-spec Coke', 'Uneven Cooling',
)
# The 3 fault modes a drum cycle can be assigned directly at construction
# (Furnace Fouling lives on the furnace's own schedule; Off-spec Coke is
# decided retroactively from the furnace's feed-quality state at cycle
# completion - see registry.py).
DRUM_OWNED_FAULT_MODES = ('Normal', 'Foam-over Risk', 'Abnormal Drum Cycle', 'Uneven Cooling')
DRUM_FAULT_WEIGHTS = {'Normal': 10, 'Foam-over Risk': 2, 'Abnormal Drum Cycle': 2, 'Uneven Cooling': 2}

# Real seconds of wall-clock time per simulated minute - same profile-switch
# pattern as app.live.config, independent env var so the two subsystems can
# be paced separately.
SPEED_PROFILES = {'demo': 6.0, 'accelerated': 2.0}
ACTIVE_SPEED_PROFILE = os.environ.get('DCU_SPEED_PROFILE', 'demo')
if ACTIVE_SPEED_PROFILE not in SPEED_PROFILES:
    raise ValueError(f"Unknown DCU_SPEED_PROFILE '{ACTIVE_SPEED_PROFILE}' - must be one of {list(SPEED_PROFILES)}")
TICK_INTERVAL_SECONDS = SPEED_PROFILES[ACTIVE_SPEED_PROFILE]
SIMULATED_MINUTES_PER_TICK = 1

# Per-parameter noise standard deviation for the live mean-reverting walk -
# illustrative calibration for a visually-reasonable demo, not derived from
# real instrument noise. Drum keys apply per-drum (each drum gets its own
# independent noise-state dict).
NOISE_STD = {
    'furnace_inlet_temp': 1.0, 'furnace_outlet_temp': 0.8, 'furnace_tube_skin_temp': 1.2,
    'furnace_feed_flow_rate': 0.3, 'fuel_gas_flow_rate': 40.0, 'fractionator_bottoms_temp': 1.0,
    'drum_pressure': 0.02, 'drum_vapor_outlet_temp': 1.0, 'drum_skin_temp': 1.5, 'drum_fill_level': 0.5,
}
NOISE_REVERSION_RATE = 0.15

# Feed CCR/sulphur are lab, not sensor, parameters (see PARAMETER_SOURCE_TYPE
# above) - resampled once per interval, held constant between samples,
# instead of regenerated every tick. Baselines/noise are illustrative, not a
# real feedstock spec.
LAB_SAMPLE_INTERVAL_MINUTES = 12 * 60
FEED_CCR_BASELINE = 18.0
FEED_CCR_LAB_NOISE_STD = 1.5
FEED_CCR_OFFSPEC_BIAS = 4.0
FEED_SULPHUR_BASELINE = 3.5
FEED_SULPHUR_LAB_NOISE_STD = 0.4
FEED_SULPHUR_OFFSPEC_BIAS = 1.5


# Furnace's own periodic fault schedule (live demo only - the training
# generator uses `force_fault`/`force_offspec` instead, see simulator.py):
# once per this many simulated minutes, there's a chance of a multi-hour
# Furnace Fouling episode, independently a chance of an off-spec-biased lab
# window, each decided deterministically per cycle index so the schedule is
# reproducible for a given furnace instance without needing mutable state.
FURNACE_FAULT_CYCLE_MINUTES = 48 * 60
FURNACE_FOULING_PROBABILITY = 0.2
FURNACE_OFFSPEC_PROBABILITY = 0.15
FAULT_EPISODE_MIN_MINUTES = 4 * 60
FAULT_EPISODE_MAX_MINUTES = 10 * 60

# Coke-yield simulation (see kpi_service.py): the simulator's OWN internal
# yield fraction, used only to derive `coke_produced_tons` - the exposed KPI
# is still `coke_produced_tons / fresh_feed_processed_tons`, never this
# fraction directly. CCR raises the fraction (consistent with the real
# CCR-drives-coke-yield relationship); illustrative coefficients, not a real
# refinery yield correlation.
BASE_YIELD_FRACTION = 0.20
YIELD_FRACTION_PER_CCR_UNIT = 0.01

# Period-based KPI rollups (This Month/Today/Current Shift - see
# kpi_service.py's period functions). Deliberately duplicated rather than
# imported from Pharma's app.config/app.services.data_service (per this
# project's process-separation rule) but matches those values exactly, by
# explicit request, so a "shift"/"day"/"month" label means the same thing
# in both processes. Two fixed 12-hour shifts, IST (UTC+5:30); a shift
# starting before midnight is attributed to the PREVIOUS calendar day.
PLANT_TIMEZONE_UTC_OFFSET_MINUTES = 330
DAY_SHIFT_START_HOUR = 6
NIGHT_SHIFT_START_HOUR = 18
DAY_SHIFT_LABEL = 'Day Shift'
NIGHT_SHIFT_LABEL = 'Night Shift'

# Illustrative coke-quality spec band (see registry.py's lab-result
# generation) - not a real product specification.
COKE_SULPHUR_SPEC_MAX_PCT = 4.5
COKE_VCM_SPEC_MAX_PCT = 12.0

# Furnace Efficiency KPI (see kpi_service.py) - a simplified heat-balance
# ratio: heat absorbed by the feed (mass flow x specific heat x temperature
# rise) over heat supplied by fuel (fuel flow x heating value). Both
# constants below are fixed illustrative placeholders for this POC, not
# measured fluid/fuel properties - a real refinery would use actual feed
# composition and fuel gas heating value.
FEED_SPECIFIC_HEAT_KJ_PER_KG_C = 2.2
FUEL_HEATING_VALUE_KJ_PER_NM3 = 20000.0
RECENT_CYCLES_FOR_KPI_ROLLUP = 20
