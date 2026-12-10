"""DCU physics simulator - FurnaceSimulator, FractionatorSimulator (both
continuous, never 'complete') and DrumCycleSimulator (one instance per drum
cycle, mirroring app.live.simulator.BatchSimulator's one-per-batch design).

POC-level: every baseline value, fault effect, and noise calibration below is
an illustrative placeholder for demo purposes, not a real refinery operating
curve - SME confirmation required before any real use. Independent of
app.live.simulator - no shared code, no shared imports.

Fault ownership is split by entity:
- Furnace owns 'Furnace Fouling' and the feed-quality 'off-spec' window, on
  its own periodic schedule (live demo) or pinned via `force_fault`/
  `force_offspec` (training-data generator - one clean label per run).
- Drum cycles own 'Foam-over Risk', 'Abnormal Drum Cycle', 'Uneven Cooling'
  directly; 'Off-spec Coke' is decided retroactively at cycle completion
  from the furnace's feed-quality state during that cycle (see registry.py),
  since the cause lives upstream but the effect (a bad coke batch) belongs to
  whichever drum was filling at the time.
"""
import random

from app.dcu import config


def _lerp(t: float, t0: float, t1: float, v0: float, v1: float) -> float:
    if t <= t0:
        return v0
    if t >= t1:
        return v1
    return v0 + (v1 - v0) * ((t - t0) / (t1 - t0))


class FurnaceSimulator:
    def __init__(self, seed: int, force_fault: str | None = None, force_offspec: bool = False):
        self._seed = seed
        self._rng = random.Random(seed)
        self._force_fault = force_fault
        self._force_offspec = force_offspec
        self._noise_state = {k: 0.0 for k in (
            'furnace_inlet_temp', 'furnace_outlet_temp', 'furnace_tube_skin_temp',
            'furnace_feed_flow_rate', 'fuel_gas_flow_rate',
        )}

    def _noise_step(self, key: str) -> float:
        pull = -config.NOISE_REVERSION_RATE * self._noise_state[key]
        shock = self._rng.gauss(0, config.NOISE_STD[key])
        self._noise_state[key] += pull + shock
        return self._noise_state[key]

    def _periodic_episode_at(self, t: float, probability: float, salt: str) -> bool:
        """Deterministic per-cycle-index episode window - pure function of
        t, no mutable state, so it's reproducible for a given furnace
        instance without needing to track whether an episode already
        started."""
        cycle_index = int(t // config.FURNACE_FAULT_CYCLE_MINUTES)
        cycle_rng = random.Random(hash((self._seed, salt, cycle_index)) & 0xFFFFFFFF)
        if cycle_rng.random() >= probability:
            return False
        cycle_start = cycle_index * config.FURNACE_FAULT_CYCLE_MINUTES
        offset = cycle_rng.uniform(0.1, 0.5) * config.FURNACE_FAULT_CYCLE_MINUTES
        duration = cycle_rng.uniform(config.FAULT_EPISODE_MIN_MINUTES, config.FAULT_EPISODE_MAX_MINUTES)
        episode_start = cycle_start + offset
        return episode_start <= t < episode_start + duration

    def active_fault_at(self, t: float) -> str | None:
        if self._force_fault is not None:
            return self._force_fault
        if self._periodic_episode_at(t, config.FURNACE_FOULING_PROBABILITY, 'fouling'):
            return 'Furnace Fouling'
        return None

    def _is_offspec_at(self, t: float) -> bool:
        if self._force_offspec:
            return True
        return self._periodic_episode_at(t, config.FURNACE_OFFSPEC_PROBABILITY, 'offspec')

    def lab_values_at(self, t: float) -> tuple[float, float]:
        """Feed CCR/sulphur are lab, not sensor, parameters - resampled once
        per config.LAB_SAMPLE_INTERVAL_MINUTES and held constant between
        samples (deterministic per sample index), not regenerated with
        per-tick noise."""
        sample_index = int(t // config.LAB_SAMPLE_INTERVAL_MINUTES)
        sample_rng = random.Random(hash((self._seed, 'lab', sample_index)) & 0xFFFFFFFF)
        ccr = config.FEED_CCR_BASELINE + sample_rng.gauss(0, config.FEED_CCR_LAB_NOISE_STD)
        sulphur = config.FEED_SULPHUR_BASELINE + sample_rng.gauss(0, config.FEED_SULPHUR_LAB_NOISE_STD)
        sample_mid_t = sample_index * config.LAB_SAMPLE_INTERVAL_MINUTES + config.LAB_SAMPLE_INTERVAL_MINUTES / 2
        if self._is_offspec_at(sample_mid_t):
            ccr += config.FEED_CCR_OFFSPEC_BIAS
            sulphur += config.FEED_SULPHUR_OFFSPEC_BIAS
        return max(5.0, ccr), max(0.5, sulphur)

    def reading_at(self, t: float, apply_noise: bool = True) -> dict[str, float]:
        fouling = self.active_fault_at(t) == 'Furnace Fouling'
        fouling_bump = 1.0 if fouling else 0.0  # binary in-episode effect, POC simplicity

        furnace_inlet_temp = 320.0
        furnace_outlet_temp = 495.0  # fuel compensates to hold this near target even while fouling
        furnace_tube_skin_temp = 620.0 + fouling_bump * 40.0
        furnace_feed_flow_rate = 180.0
        fuel_gas_flow_rate = 4200.0 + fouling_bump * 650.0

        if apply_noise:
            furnace_inlet_temp += self._noise_step('furnace_inlet_temp')
            furnace_outlet_temp += self._noise_step('furnace_outlet_temp')
            furnace_tube_skin_temp += self._noise_step('furnace_tube_skin_temp')
            furnace_feed_flow_rate += self._noise_step('furnace_feed_flow_rate')
            fuel_gas_flow_rate += self._noise_step('fuel_gas_flow_rate')

        feed_ccr, feed_sulphur = self.lab_values_at(t)

        return {
            'furnace_inlet_temp': round(furnace_inlet_temp, 2),
            'furnace_outlet_temp': round(furnace_outlet_temp, 2),
            'furnace_tube_skin_temp': round(furnace_tube_skin_temp, 2),
            'furnace_feed_flow_rate': round(max(0.0, furnace_feed_flow_rate), 2),
            'fuel_gas_flow_rate': round(max(0.0, fuel_gas_flow_rate), 1),
            'feed_ccr': round(feed_ccr, 2),
            'feed_sulphur_content': round(feed_sulphur, 2),
        }


class FractionatorSimulator:
    def __init__(self, seed: int):
        self._rng = random.Random(seed)
        self._noise_state = 0.0

    def reading_at(self, t: float, apply_noise: bool = True) -> dict[str, float]:
        baseline = 360.0
        if apply_noise:
            pull = -config.NOISE_REVERSION_RATE * self._noise_state
            shock = self._rng.gauss(0, config.NOISE_STD['fractionator_bottoms_temp'])
            self._noise_state += pull + shock
            baseline += self._noise_state
        return {'fractionator_bottoms_temp': round(baseline, 2)}


class DrumCycleSimulator:
    def __init__(self, drum_id: str, cycle_number: int, seed: int, fault_label: str = 'Normal'):
        self.drum_id = drum_id
        self.cycle_number = cycle_number
        self.fault_label = fault_label
        self._rng = random.Random(seed)
        self._boundaries = self._build_phase_boundaries()
        self._noise_state = {k: 0.0 for k in (
            'drum_pressure', 'drum_vapor_outlet_temp', 'drum_skin_temp', 'drum_fill_level',
        )}

    def _build_phase_boundaries(self) -> dict[str, float]:
        def jitter(minutes: int) -> float:
            return round(minutes * self._rng.uniform(0.9, 1.1))

        durations = dict(config.NOMINAL_DRUM_PHASE_DURATIONS)
        if self.fault_label == 'Abnormal Drum Cycle':
            # Stretched/compressed well beyond the normal +/-10% jitter, so
            # actual cycle time deviates materially from target - the
            # required visible effect, not just a label.
            durations['filling'] = int(durations['filling'] * self._rng.choice([0.55, 1.6]))

        warm_up = jitter(durations['warm_up'])
        filling = jitter(durations['filling'])
        steam_out = jitter(durations['steam_out'])
        cooling = jitter(durations['cooling'])
        decoking = jitter(durations['decoking'])
        inspection = jitter(durations['inspection'])

        warm_up_end = warm_up
        filling_end = warm_up_end + filling
        steam_out_end = filling_end + steam_out
        cooling_end = steam_out_end + cooling
        decoking_end = cooling_end + decoking
        inspection_end = decoking_end + inspection
        return {
            'warm_up_end': warm_up_end, 'filling_end': filling_end, 'steam_out_end': steam_out_end,
            'cooling_end': cooling_end, 'decoking_end': decoking_end, 'inspection_end': inspection_end,
        }

    def target_duration_minutes(self) -> int:
        return int(self._boundaries['inspection_end'])

    def phase_at(self, t: float) -> str:
        b = self._boundaries
        if t < b['warm_up_end']:
            return 'warm_up'
        if t < b['filling_end']:
            return 'filling'
        if t < b['steam_out_end']:
            return 'steam_out'
        if t < b['cooling_end']:
            return 'cooling'
        if t < b['decoking_end']:
            return 'decoking'
        if t < b['inspection_end']:
            return 'inspection'
        return 'complete'

    def _fill_level_baseline(self, t: float) -> float:
        b = self._boundaries
        if t < b['warm_up_end']:
            return 0.0
        if t >= b['filling_end']:
            return 0.0 if t >= b['steam_out_end'] else 95.0
        frac = (t - b['warm_up_end']) / (b['filling_end'] - b['warm_up_end'])
        if self.fault_label == 'Foam-over Risk':
            # Rises faster than the normal fill profile - required visible
            # effect.
            frac = min(1.0, frac * 1.35)
        return 95.0 * frac

    def _pressure_baseline(self, t: float) -> float:
        b = self._boundaries
        if t < b['warm_up_end'] or t >= b['steam_out_end']:
            return 1.2
        return 4.5

    def _vapor_outlet_temp_baseline(self, t: float) -> float:
        b = self._boundaries
        if t < b['warm_up_end']:
            return 180.0
        if t < b['filling_end']:
            return _lerp(t, b['warm_up_end'], b['filling_end'], 420.0, 460.0)
        if t < b['steam_out_end']:
            return 300.0
        if t < b['cooling_end']:
            return _lerp(t, b['steam_out_end'], b['cooling_end'], 300.0, 60.0)
        return 60.0

    def _skin_temps_at(self, t: float) -> tuple[float, float]:
        """Two virtual elevation points, averaged into the single exposed
        drum_skin_temp; their spread is engineered-feature-only (see
        skin_temp_spread_at), since only one skin-temperature parameter is
        in the 12-parameter list."""
        b = self._boundaries
        if t < b['warm_up_end']:
            return 150.0, 150.0
        if t < b['filling_end']:
            level = _lerp(t, b['warm_up_end'], b['filling_end'], 150.0, 480.0)
            return level, level
        if t < b['cooling_end']:
            start_temp, end_temp = 480.0, 80.0
            if self.fault_label == 'Uneven Cooling':
                # Spread stays large instead of converging - required
                # visible effect, not just a label.
                upper = _lerp(t, b['steam_out_end'], b['cooling_end'], start_temp, end_temp + 40.0)
                lower = _lerp(t, b['steam_out_end'], b['cooling_end'], start_temp, end_temp - 10.0)
                return upper, lower
            level = _lerp(t, b['steam_out_end'], b['cooling_end'], start_temp, end_temp)
            return level, level
        return 70.0, 70.0

    def skin_temp_spread_at(self, t: float) -> float:
        upper, lower = self._skin_temps_at(t)
        return round(abs(upper - lower), 2)

    def _noise_step(self, key: str) -> float:
        pull = -config.NOISE_REVERSION_RATE * self._noise_state[key]
        shock = self._rng.gauss(0, config.NOISE_STD[key])
        self._noise_state[key] += pull + shock
        return self._noise_state[key]

    def reading_at(self, t: float, apply_noise: bool = True) -> dict[str, float]:
        fill_level = self._fill_level_baseline(t)
        pressure = self._pressure_baseline(t)
        vapor_outlet_temp = self._vapor_outlet_temp_baseline(t)
        upper, lower = self._skin_temps_at(t)
        skin_temp = (upper + lower) / 2

        if apply_noise:
            fill_level += self._noise_step('drum_fill_level')
            pressure += self._noise_step('drum_pressure')
            if self.fault_label == 'Foam-over Risk' and self.phase_at(t) == 'filling':
                # Erratic, not just noisy, during foam-over - occasional
                # sharp dips as foam carries liquid overhead.
                vapor_outlet_temp += self._noise_step('drum_vapor_outlet_temp') * 3.0
                if self._rng.random() < 0.08:
                    vapor_outlet_temp -= self._rng.uniform(15.0, 35.0)
            else:
                vapor_outlet_temp += self._noise_step('drum_vapor_outlet_temp')
            skin_temp += self._noise_step('drum_skin_temp')

        return {
            'drum_pressure': round(max(0.0, pressure), 3),
            'drum_vapor_outlet_temp': round(vapor_outlet_temp, 2),
            'drum_skin_temp': round(skin_temp, 2),
            'drum_fill_level': round(max(0.0, min(100.0, fill_level)), 2),
        }
