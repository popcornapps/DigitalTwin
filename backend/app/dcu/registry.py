"""In-memory store of every DCU unit's 4 entities (Furnace-01, Fractionator-01,
Drum-A, Drum-B) and their simulators - same ephemeral-live-state design as
app.live.registry, but fully independent (no shared imports, no shared
tables). Still one singleton registry; it just now tracks config.DCU_UNIT_IDS
worth of units internally instead of exactly one, with entity IDs prefixed
per unit (e.g. 'DCU-1-DRUM-A') so every entity_id stays globally unique.

Completed drum cycles' telemetry + lab results are persisted to Postgres at
completion (persist_completed_cycle); Furnace/Fractionator telemetry
(continuous, never 'complete') is flushed periodically instead of per-tick
(flush_continuous_telemetry) - both write to the dcu_* tables only.

Thread-safety: mutations go through self._lock (reentrant), same reasoning
as app.live.registry - cheap in-memory work held only for microseconds,
except the (infrequent - roughly once per simulated cycle, not per tick)
Postgres writes around a cycle boundary, which is an accepted POC trade-off
rather than a fully lock-free design.
"""
import random
import threading
from datetime import datetime, timezone

import psycopg2.extras

from app.db import connection
from app.dcu import config
from app.dcu.models import DcuDrumCycle, DcuTelemetryReading
from app.dcu.simulator import DrumCycleSimulator, FractionatorSimulator, FurnaceSimulator

CONTINUOUS_FLUSH_INTERVAL_TICKS = 60
CONTINUOUS_KEEP_IN_MEMORY = 300

_TELEMETRY_COLUMNS = (
    'entity_id', 'cycle_id', 'elapsed_minutes', 'recorded_at',
    'furnace_inlet_temp', 'furnace_outlet_temp', 'furnace_tube_skin_temp', 'furnace_feed_flow_rate',
    'fuel_gas_flow_rate', 'feed_ccr', 'feed_sulphur_content', 'fractionator_bottoms_temp',
    'drum_pressure', 'drum_vapor_outlet_temp', 'drum_skin_temp', 'drum_fill_level',
)

_ENTITY_SUFFIXES = ('-FURNACE-01', '-FRACTIONATOR-01', '-DRUM-A', '-DRUM-B')


def furnace_id(unit_id: str) -> str:
    return f'{unit_id}-FURNACE-01'


def fractionator_id(unit_id: str) -> str:
    return f'{unit_id}-FRACTIONATOR-01'


def drum_ids(unit_id: str) -> tuple[str, str]:
    return (f'{unit_id}-DRUM-A', f'{unit_id}-DRUM-B')


def unit_of(entity_id: str) -> str:
    """Recovers the unit id from any unit-prefixed entity id - a plain
    string split won't do since unit_id itself contains a hyphen
    ('DCU-1'), so this matches on the known entity-kind suffixes instead."""
    for suffix in _ENTITY_SUFFIXES:
        if entity_id.endswith(suffix):
            return entity_id[: -len(suffix)]
    raise ValueError(f'Unrecognized DCU entity id: {entity_id!r}')


def _reading_row(r: DcuTelemetryReading) -> tuple:
    return tuple(getattr(r, col) for col in _TELEMETRY_COLUMNS)


def _insert_telemetry_rows(cur, rows: list[DcuTelemetryReading]) -> None:
    if not rows:
        return
    psycopg2.extras.execute_values(
        cur,
        f'INSERT INTO dcu_telemetry ({", ".join(_TELEMETRY_COLUMNS)}) VALUES %s',
        [_reading_row(r) for r in rows],
    )


def _pick_drum_fault() -> str:
    modes = list(config.DRUM_FAULT_WEIGHTS.keys())
    weights = list(config.DRUM_FAULT_WEIGHTS.values())
    return random.choices(modes, weights=weights, k=1)[0]


# The only fault labels the simulator itself branches on (see simulator.py's
# DrumCycleSimulator) - 'Off-spec Coke' is a post-hoc relabel persist_completed_
# cycle applies when a lab result happens to come back off-spec regardless of
# fault, not a simulator input, so it can't be force-injected.
VALID_FORCED_FAULTS = set(config.DRUM_FAULT_WEIGHTS)


class DcuRegistry:
    def __init__(self):
        self._lock = threading.RLock()

        # Authoritative list of units that currently exist - NOT re-read from
        # config.DCU_UNIT_IDS after startup. all_drum_ids()/tick_all()/
        # list_entities() all iterate this instead, so a unit created at
        # runtime (create_unit) is picked up by the scheduler/alerting/API
        # with zero changes needed anywhere else - see create_unit/delete_unit.
        self._unit_ids: list[str] = []
        # unit_id -> 'auto' (seeded at process startup, protected from
        # deletion) | 'manual' (created via Settings, deletable).
        self._unit_sources: dict[str, str] = {}

        self._furnace_seeds: dict[str, int] = {}
        self._fractionator_seeds: dict[str, int] = {}
        self._furnaces: dict[str, FurnaceSimulator] = {}
        self._fractionators: dict[str, FractionatorSimulator] = {}
        self._furnace_elapsed: dict[str, int] = {}
        self._drum_seeds: dict[str, int] = {}
        self._continuous_history: list[DcuTelemetryReading] = []  # every unit's Furnace/Fractionator rows, tagged by entity_id
        self._continuous_last_flush_tick = 0
        self._tick_count = 0

        self._drum_cycles: dict[str, DcuDrumCycle] = {}
        self._drum_simulators: dict[str, DrumCycleSimulator] = {}
        self._drum_cycle_numbers: dict[str, int] = {}
        self._drum_history: dict[str, list[DcuTelemetryReading]] = {}
        # Per-active-cycle accumulators feeding the Coke Yield KPI's mass
        # balance - see kpi_service.py. Reset each time a new cycle starts.
        self._cycle_feed_accum: dict[str, dict] = {}
        # Settings-page override: drum_id -> fault_label, consumed (popped)
        # the next time _start_new_cycle runs for that drum, instead of the
        # usual weighted-random pick - one-shot, applies to the NEXT cycle
        # only, never the one currently running.
        self._forced_next_fault: dict[str, str] = {}

        for unit_id in config.DCU_UNIT_IDS:
            self._seed_unit_state(unit_id, source='auto')

    def _seed_unit_state(self, unit_id: str, source: str) -> None:
        """Initializes every in-memory structure a unit needs (furnace/
        fractionator simulators + elapsed counter, and empty drum-cycle
        bookkeeping for both its drums) WITHOUT starting any drum cycle or
        touching Postgres - called both for the startup units (__init__) and
        for a newly- or previously-created manual unit (create_unit/
        seed_defaults' restore pass). Drum cycles are started separately
        (_start_new_cycle) once this state exists."""
        self._unit_ids.append(unit_id)
        self._unit_sources[unit_id] = source
        f_seed = hash(furnace_id(unit_id)) & 0xFFFFFFFF
        fr_seed = hash(fractionator_id(unit_id)) & 0xFFFFFFFF
        self._furnace_seeds[unit_id] = f_seed
        self._fractionator_seeds[unit_id] = fr_seed
        self._furnaces[unit_id] = FurnaceSimulator(seed=f_seed)
        self._fractionators[unit_id] = FractionatorSimulator(seed=fr_seed)
        self._furnace_elapsed[unit_id] = 0
        for drum_id in drum_ids(unit_id):
            self._drum_cycle_numbers[drum_id] = 0
            self._drum_history[drum_id] = []

    def all_unit_ids(self) -> list[str]:
        with self._lock:
            return list(self._unit_ids)

    def unit_source(self, unit_id: str) -> str | None:
        with self._lock:
            return self._unit_sources.get(unit_id)

    def all_drum_ids(self) -> list[str]:
        with self._lock:
            return [d for uid in self._unit_ids for d in drum_ids(uid)]

    def create_unit(self, drum_a_fault: str | None = None, drum_b_fault: str | None = None) -> str:
        """Settings-page "Create New DCU" control - mirrors Pharma's
        createRunningBatch in spirit: a brand-new, fully independent unit
        (own furnace/fractionator/2 drums, own telemetry/cycles/alerts/KPIs/
        ML predictions - entity IDs are unit-prefixed by construction, see
        furnace_id/fractionator_id/drum_ids, so nothing can collide with an
        existing unit). Unlike a batch, a DCU unit never "completes" - it's
        closer to a new production line - so it's recorded in dcu_units and
        restored across a backend restart (see seed_defaults), not left
        purely in-memory like Pharma's running batches."""
        with self._lock:
            existing_numbers = [int(uid.split('-')[1]) for uid in self._unit_ids if uid.split('-')[1].isdigit()]
            unit_id = f'DCU-{max(existing_numbers, default=0) + 1}'
            self._seed_unit_state(unit_id, source='manual')

        with connection() as conn, conn.cursor() as cur:
            cur.execute(
                'INSERT INTO dcu_units (unit_id, source, created_at) VALUES (%s, %s, %s)',
                (unit_id, 'manual', datetime.now(timezone.utc)),
            )
            conn.commit()

        drum_a, drum_b = drum_ids(unit_id)
        if drum_a_fault:
            self.force_next_fault(drum_a, drum_a_fault)
        if drum_b_fault:
            self.force_next_fault(drum_b, drum_b_fault)
        # Same stagger as seed_defaults, so this unit's 2 drums don't start
        # in lockstep either.
        offset = config.NOMINAL_DRUM_PHASE_DURATIONS['warm_up'] + config.NOMINAL_DRUM_PHASE_DURATIONS['filling'] // 2
        self._start_new_cycle(drum_a)
        self._start_new_cycle(drum_b, initial_elapsed=offset)
        return unit_id

    def delete_unit(self, unit_id: str) -> None:
        """Only a 'manual' unit can be deleted - the 2 'auto' units seeded at
        startup are protected, same spirit as Pharma blocking deletion of a
        still-Running batch (here, there's no equivalent 'stopped' state to
        wait for - an auto unit is simply never deletable). Refuses if the
        unit's cycle is the currently-selected Golden Cycle (shared/global -
        see dcu_golden_cycle), since that reference must keep resolving."""
        with self._lock:
            if unit_id not in self._unit_ids:
                raise ValueError(f"'{unit_id}' is not a known DCU unit")
            if self._unit_sources.get(unit_id) != 'manual':
                raise ValueError(f"'{unit_id}' was auto-created at startup and cannot be deleted")
            drum_a, drum_b = drum_ids(unit_id)

        with connection() as conn, conn.cursor() as cur:
            cur.execute('SELECT cycle_id FROM dcu_golden_cycle ORDER BY id DESC LIMIT 1')
            golden_row = cur.fetchone()
            if golden_row:
                cur.execute('SELECT drum_id FROM dcu_drum_cycles WHERE cycle_id = %s', (golden_row[0],))
                cycle_row = cur.fetchone()
                if cycle_row and cycle_row[0] in (drum_a, drum_b):
                    raise ValueError(
                        f"Cannot delete '{unit_id}' - its cycle is the currently selected Golden Cycle. "
                        'Regenerate the Golden Cycle first (see scripts/dcu/generate-golden-cycle).'
                    )

        # Remove from the in-memory registry FIRST (under lock) so the
        # scheduler's very next tick already stops touching this unit, before
        # cascading the Postgres deletes below.
        with self._lock:
            self._unit_ids.remove(unit_id)
            self._unit_sources.pop(unit_id, None)
            self._furnace_seeds.pop(unit_id, None)
            self._fractionator_seeds.pop(unit_id, None)
            self._furnaces.pop(unit_id, None)
            self._fractionators.pop(unit_id, None)
            self._furnace_elapsed.pop(unit_id, None)
            for drum_id in (drum_a, drum_b):
                self._drum_seeds.pop(drum_id, None)
                cycle = self._drum_cycles.pop(drum_id, None)
                self._drum_simulators.pop(drum_id, None)
                self._drum_cycle_numbers.pop(drum_id, None)
                self._drum_history.pop(drum_id, None)
                self._forced_next_fault.pop(drum_id, None)
                if cycle is not None:
                    self._cycle_feed_accum.pop(cycle.cycle_id, None)
            self._continuous_history = [r for r in self._continuous_history if unit_of(r.entity_id) != unit_id]

        entity_ids = [furnace_id(unit_id), fractionator_id(unit_id), drum_a, drum_b]
        with connection() as conn, conn.cursor() as cur:
            cur.execute(
                'DELETE FROM dcu_ml_predictions WHERE cycle_id IN (SELECT cycle_id FROM dcu_drum_cycles WHERE unit_id = %s)',
                (unit_id,),
            )
            cur.execute('DELETE FROM dcu_lab_results WHERE drum_id IN (%s, %s)', (drum_a, drum_b))
            cur.execute('DELETE FROM dcu_telemetry WHERE entity_id = ANY(%s)', (entity_ids,))
            cur.execute('DELETE FROM dcu_alerts WHERE unit_id = %s', (unit_id,))
            cur.execute('DELETE FROM dcu_kpi_history WHERE unit_id = %s', (unit_id,))
            cur.execute('DELETE FROM dcu_drum_cycles WHERE unit_id = %s', (unit_id,))
            cur.execute('DELETE FROM dcu_units WHERE unit_id = %s', (unit_id,))
            conn.commit()

    def force_next_fault(self, drum_id: str, fault_label: str) -> None:
        if drum_id not in self._drum_cycle_numbers:
            raise ValueError(f"'{drum_id}' is not a known DCU drum")
        if fault_label not in VALID_FORCED_FAULTS:
            raise ValueError(f"'{fault_label}' is not a valid forced fault")
        with self._lock:
            self._forced_next_fault[drum_id] = fault_label

    # --- Seeding / cycle lifecycle ---

    def seed_defaults(self) -> None:
        with self._lock:
            if self._drum_cycles:
                return

            # Restores any unit created manually in a PREVIOUS process (via
            # create_unit) before resuming cycle numbering below - without
            # this, a manually-created unit would silently disappear across
            # a backend restart, since config.DCU_UNIT_IDS only ever lists
            # the 2 auto units. Idempotent no-op for a fresh install (only
            # DCU-1/DCU-2 exist in dcu_units, already seeded in __init__).
            with connection() as conn, conn.cursor() as cur:
                cur.execute("SELECT unit_id FROM dcu_units WHERE source = 'manual' ORDER BY unit_id")
                for (unit_id,) in cur.fetchall():
                    if unit_id not in self._unit_ids:
                        self._seed_unit_state(unit_id, source='manual')

            # This registry is in-memory/ephemeral like app.live.registry's -
            # it does not resume a mid-cycle simulator across a restart. But
            # a previous process's last cycle per drum may still be sitting
            # in Postgres as 'Running' (it never got the chance to persist
            # Completed) - resume cycle numbering from there instead of
            # restarting at #1 (which would collide on the primary key), and
            # clear those orphaned rows, which by design have zero telemetry
            # attached yet (telemetry only flushes to Postgres at
            # completion - see persist_completed_cycle).
            with connection() as conn, conn.cursor() as cur:
                cur.execute('SELECT drum_id, max(cycle_number) FROM dcu_drum_cycles GROUP BY drum_id')
                for drum_id, max_cycle_number in cur.fetchall():
                    if drum_id in self._drum_cycle_numbers:  # ignores rows from a pre-multi-unit entity-id scheme
                        self._drum_cycle_numbers[drum_id] = max_cycle_number
                # Unlike telemetry (only flushed at completion), ML
                # predictions ARE written per-tick for a Running cycle (see
                # app.dcu.ml.predict_and_record), so an orphaned Running
                # cycle can have dependent rows there - clear those first.
                cur.execute(
                    "DELETE FROM dcu_ml_predictions WHERE cycle_id IN "
                    "(SELECT cycle_id FROM dcu_drum_cycles WHERE status = 'Running')"
                )
                cur.execute("DELETE FROM dcu_drum_cycles WHERE status = 'Running'")
                conn.commit()

            # Offset so the two drums within a unit are never in the same
            # phase at once - "two independent drums running at different
            # stages." Each unit seeds independently of the others.
            offset = config.NOMINAL_DRUM_PHASE_DURATIONS['warm_up'] + config.NOMINAL_DRUM_PHASE_DURATIONS['filling'] // 2
            for unit_id in self._unit_ids:
                drum_a, drum_b = drum_ids(unit_id)
                self._start_new_cycle(drum_a)
                self._start_new_cycle(drum_b, initial_elapsed=offset)

    def _start_new_cycle(self, drum_id: str, initial_elapsed: int = config.PREFILL_MINUTES) -> None:
        self._drum_cycle_numbers[drum_id] += 1
        cycle_number = self._drum_cycle_numbers[drum_id]
        cycle_id = f'{drum_id}-CYC-{cycle_number:04d}'
        fault_label = self._forced_next_fault.pop(drum_id, None) or _pick_drum_fault()
        seed = hash((drum_id, cycle_number)) & 0xFFFFFFFF
        self._drum_seeds[drum_id] = seed
        simulator = DrumCycleSimulator(drum_id, cycle_number, seed, fault_label=fault_label)
        cycle = DcuDrumCycle(
            cycle_id=cycle_id, drum_id=drum_id, cycle_number=cycle_number,
            phase=simulator.phase_at(initial_elapsed), status='Running',
            started_at=datetime.now(timezone.utc), elapsed_minutes=initial_elapsed,
            target_duration_minutes=simulator.target_duration_minutes(), fault_label=fault_label,
        )
        self._drum_cycles[drum_id] = cycle
        self._drum_simulators[drum_id] = simulator
        self._drum_history[drum_id] = []
        self._cycle_feed_accum[cycle_id] = {
            'feed_tons': 0.0, 'ccr_sum': 0.0, 'sulphur_sum': 0.0, 'sample_count': 0,
            'filling_start': None, 'filling_end': None,
        }

        with connection() as conn, conn.cursor() as cur:
            cur.execute(
                'INSERT INTO dcu_drum_cycles (cycle_id, drum_id, unit_id, cycle_number, phase, status, started_at, '
                'target_duration_minutes, elapsed_minutes, fault_label) VALUES (%s,%s,%s,%s,%s,%s,%s,%s,%s,%s)',
                (cycle.cycle_id, cycle.drum_id, unit_of(drum_id), cycle.cycle_number, cycle.phase, cycle.status,
                 cycle.started_at, cycle.target_duration_minutes, cycle.elapsed_minutes, cycle.fault_label),
            )
            conn.commit()

        # Instant pre-fill (same approach as app.live.registry.create) so a
        # newly (re)started drum has history to show immediately instead of
        # a real-time wait, and so each unit's Drum-B actually starts
        # mid-phase.
        for t in range(0, initial_elapsed + 1):
            self._append_drum_reading(drum_id, t)

    def _append_drum_reading(self, drum_id: str, t: int) -> None:
        cycle = self._drum_cycles[drum_id]
        simulator = self._drum_simulators[drum_id]
        values = simulator.reading_at(t)
        cycle.phase = simulator.phase_at(t)
        cycle.elapsed_minutes = t
        reading = DcuTelemetryReading(
            entity_id=drum_id, cycle_id=cycle.cycle_id, elapsed_minutes=t,
            recorded_at=datetime.now(timezone.utc), **values,
        )
        self._drum_history[drum_id].append(reading)

        if cycle.phase == 'filling':
            unit_id = unit_of(drum_id)
            furnace_values = self._furnaces[unit_id].reading_at(self._furnace_elapsed[unit_id])
            accum = self._cycle_feed_accum[cycle.cycle_id]
            accum['feed_tons'] += furnace_values['furnace_feed_flow_rate'] / 60.0  # t/h over a 1-sim-minute tick
            accum['ccr_sum'] += furnace_values['feed_ccr']
            accum['sulphur_sum'] += furnace_values['feed_sulphur_content']
            accum['sample_count'] += 1
            if accum['filling_start'] is None:
                accum['filling_start'] = t
            accum['filling_end'] = t

    def tick_all(self) -> list[str]:
        """Advances every unit's every entity by one simulated minute.
        Returns the drum_ids whose cycle just completed this tick, for the
        scheduler to persist + auto-restart (via persist_completed_cycle)."""
        with self._lock:
            self._tick_count += 1
            for unit_id in self._unit_ids:
                self._furnace_elapsed[unit_id] += config.SIMULATED_MINUTES_PER_TICK
                elapsed = self._furnace_elapsed[unit_id]
                furnace_values = self._furnaces[unit_id].reading_at(elapsed)
                self._continuous_history.append(DcuTelemetryReading(
                    entity_id=furnace_id(unit_id), cycle_id=None, elapsed_minutes=elapsed,
                    recorded_at=datetime.now(timezone.utc), **furnace_values,
                ))
                fractionator_values = self._fractionators[unit_id].reading_at(elapsed)
                self._continuous_history.append(DcuTelemetryReading(
                    entity_id=fractionator_id(unit_id), cycle_id=None, elapsed_minutes=elapsed,
                    recorded_at=datetime.now(timezone.utc), **fractionator_values,
                ))

            completed: list[str] = []
            for drum_id in self.all_drum_ids():
                cycle = self._drum_cycles[drum_id]
                next_t = cycle.elapsed_minutes + config.SIMULATED_MINUTES_PER_TICK
                if next_t >= cycle.target_duration_minutes:
                    self._append_drum_reading(drum_id, cycle.target_duration_minutes)
                    cycle.status = 'Completed'
                    cycle.completed_at = datetime.now(timezone.utc)
                    completed.append(drum_id)
                else:
                    self._append_drum_reading(drum_id, next_t)
            return completed

    def persist_completed_cycle(self, drum_id: str) -> None:
        """Computes the mass-balance KPI inputs + a simulated lab result,
        writes the completed cycle's full telemetry history + lab result to
        Postgres, then auto-restarts the next cycle for this drum. Call only
        for a drum_id that tick_all() just reported as completed."""
        with self._lock:
            cycle = self._drum_cycles[drum_id]
            history = list(self._drum_history[drum_id])
            accum = self._cycle_feed_accum.get(
                cycle.cycle_id,
                {'feed_tons': 0.0, 'ccr_sum': 0.0, 'sulphur_sum': 0.0, 'sample_count': 0, 'filling_start': None, 'filling_end': None},
            )

        sample_count = max(1, accum['sample_count'])
        avg_ccr = accum['ccr_sum'] / sample_count
        avg_sulphur = accum['sulphur_sum'] / sample_count
        # Internal yield fraction, influenced by feed CCR (consistent with
        # the real CCR-drives-coke-yield relationship) - the exposed Coke
        # Yield KPI is still coke_produced_tons / fresh_feed_processed_tons,
        # never this fraction directly. See app.dcu.config's own comment.
        yield_fraction = max(
            0.10, min(0.35, config.BASE_YIELD_FRACTION + config.YIELD_FRACTION_PER_CCR_UNIT * (avg_ccr - config.FEED_CCR_BASELINE)),
        )
        fresh_feed_processed_tons = round(accum['feed_tons'], 2)
        coke_produced_tons = round(fresh_feed_processed_tons * yield_fraction, 2)

        rng = random.Random(hash(cycle.cycle_id) & 0xFFFFFFFF)
        sulphur_pct = round(max(0.1, avg_sulphur * 1.1 + rng.gauss(0, 0.3)), 2)
        vcm_pct = round(max(1.0, 9.0 + (avg_ccr - config.FEED_CCR_BASELINE) * 0.4 + rng.gauss(0, 1.0)), 2)
        metals_ppm = round(max(10.0, 250.0 + rng.gauss(0, 40.0)), 1)
        moisture_pct = round(max(0.0, 6.0 + rng.gauss(0, 1.0)), 2)
        off_spec = sulphur_pct > config.COKE_SULPHUR_SPEC_MAX_PCT or vcm_pct > config.COKE_VCM_SPEC_MAX_PCT

        with self._lock:
            if off_spec and cycle.fault_label == 'Normal':
                cycle.fault_label = 'Off-spec Coke'
            cycle.fresh_feed_processed_tons = fresh_feed_processed_tons
            cycle.coke_produced_tons = coke_produced_tons
            fault_label = cycle.fault_label
            completed_at = cycle.completed_at
            elapsed_minutes = cycle.elapsed_minutes
            phase = cycle.phase

        with connection() as conn, conn.cursor() as cur:
            cur.execute(
                'UPDATE dcu_drum_cycles SET status=%s, completed_at=%s, elapsed_minutes=%s, phase=%s, '
                'fresh_feed_processed_tons=%s, coke_produced_tons=%s, fault_label=%s, '
                'filling_start_minute=%s, filling_end_minute=%s WHERE cycle_id=%s',
                ('Completed', completed_at, elapsed_minutes, phase,
                 fresh_feed_processed_tons, coke_produced_tons, fault_label,
                 accum.get('filling_start'), accum.get('filling_end'), cycle.cycle_id),
            )
            _insert_telemetry_rows(cur, history)
            cur.execute(
                'INSERT INTO dcu_lab_results (cycle_id, drum_id, measured_at, sulphur_pct, metals_ppm, vcm_pct, moisture_pct, off_spec) '
                'VALUES (%s,%s,%s,%s,%s,%s,%s,%s)',
                (cycle.cycle_id, drum_id, datetime.now(timezone.utc), sulphur_pct, metals_ppm, vcm_pct, moisture_pct, off_spec),
            )
            conn.commit()

        with self._lock:
            self._cycle_feed_accum.pop(cycle.cycle_id, None)
            self._start_new_cycle(drum_id)

    def flush_continuous_telemetry(self) -> None:
        """Furnace/Fractionator never 'complete', so their telemetry is
        flushed to Postgres periodically instead of at a natural boundary -
        see CONTINUOUS_FLUSH_INTERVAL_TICKS. One tick always advances every
        unit by exactly one simulated minute, so counting ticks is
        equivalent to counting simulated minutes here."""
        with self._lock:
            if self._tick_count - self._continuous_last_flush_tick < CONTINUOUS_FLUSH_INTERVAL_TICKS:
                return
            to_flush = list(self._continuous_history)
            self._continuous_last_flush_tick = self._tick_count
            self._continuous_history = self._continuous_history[-CONTINUOUS_KEEP_IN_MEMORY:]

        if not to_flush:
            return
        with connection() as conn, conn.cursor() as cur:
            _insert_telemetry_rows(cur, to_flush)
            conn.commit()

    # --- Read access (live view / router / alerting / ML feature building) ---

    def list_entities(self, unit_id: str | None = None) -> list[dict]:
        with self._lock:
            units = [unit_id] if unit_id else list(self._unit_ids)
            entities = []
            for uid in units:
                entities.append({
                    'entity_id': furnace_id(uid), 'kind': 'furnace', 'phase': 'operating', 'status': 'Running',
                    'elapsed_minutes': self._furnace_elapsed[uid], 'target_duration_minutes': None, 'unit_id': uid,
                })
                entities.append({
                    'entity_id': fractionator_id(uid), 'kind': 'fractionator', 'phase': 'operating', 'status': 'Running',
                    'elapsed_minutes': self._furnace_elapsed[uid], 'target_duration_minutes': None, 'unit_id': uid,
                })
                for drum_id in drum_ids(uid):
                    cycle = self._drum_cycles[drum_id]
                    entities.append({
                        'entity_id': drum_id, 'kind': 'drum', 'phase': cycle.phase, 'status': cycle.status,
                        'elapsed_minutes': cycle.elapsed_minutes, 'target_duration_minutes': cycle.target_duration_minutes,
                        'cycle_id': cycle.cycle_id, 'cycle_number': cycle.cycle_number, 'fault_label': cycle.fault_label,
                        'unit_id': uid,
                    })
            return entities

    def get_recent_telemetry(self, entity_id: str, since_elapsed_minutes: int = -1) -> list[DcuTelemetryReading]:
        with self._lock:
            history = self._drum_history[entity_id] if entity_id in self._drum_history else self._continuous_history
            return [r for r in history if r.entity_id == entity_id and r.elapsed_minutes > since_elapsed_minutes]

    def get_latest_reading(self, entity_id: str) -> DcuTelemetryReading | None:
        readings = self.get_recent_telemetry(entity_id)
        return readings[-1] if readings else None

    def get_combined_context(self, drum_id: str) -> dict:
        """Merges the drum's own latest reading with its unit's furnace's/
        fractionator's latest - the shared upstream/downstream parameters a
        drum's own telemetry doesn't carry. Used for alerting and the ML
        feature row."""
        unit_id = unit_of(drum_id)
        combined: dict = {}
        for reading in (
            self.get_latest_reading(furnace_id(unit_id)), self.get_latest_reading(fractionator_id(unit_id)), self.get_latest_reading(drum_id),
        ):
            if reading is None:
                continue
            for key in config.ALL_PARAMETER_KEYS:
                value = getattr(reading, key, None)
                if value is not None:
                    combined[key] = value
        return combined

    def get_cycle(self, drum_id: str) -> DcuDrumCycle | None:
        with self._lock:
            return self._drum_cycles.get(drum_id)

    def get_phase_boundaries(self, drum_id: str) -> dict[str, int] | None:
        """This drum's OWN current cycle's real phase boundary minutes
        (warm_up_end, filling_end, steam_out_end, cooling_end, decoking_end,
        inspection_end) - whatever this cycle's actual jittered/faulted
        timing turned out to be. Used by app.dcu.golden_reference to work out
        which phase elapsed_minutes falls in and how far through it, so that
        can be matched against the Golden Cycle's own (different) timing by
        relative position rather than raw minute."""
        with self._lock:
            simulator = self._drum_simulators.get(drum_id)
            return dict(simulator._boundaries) if simulator is not None else None

    def skin_temp_spread(self, drum_id: str) -> float:
        with self._lock:
            cycle = self._drum_cycles[drum_id]
            simulator = self._drum_simulators[drum_id]
            return simulator.skin_temp_spread_at(cycle.elapsed_minutes)

    def tube_skin_temp_slope(self, drum_id: str, window_minutes: int = 30) -> float:
        """furnace_tube_skin_temp slope for THIS drum's unit's furnace, over
        the recent window - an engineered feature for both alerting and the
        ML classifier (Furnace Fouling signal)."""
        unit_id = unit_of(drum_id)
        with self._lock:
            recent = [r for r in self._continuous_history if r.entity_id == furnace_id(unit_id)][-window_minutes:]
        if len(recent) < 2:
            return 0.0
        return round((recent[-1].furnace_tube_skin_temp - recent[0].furnace_tube_skin_temp) / max(1, len(recent) - 1), 4)

    def fill_level_slope(self, drum_id: str, window_minutes: int = 15) -> float:
        with self._lock:
            recent = self._drum_history[drum_id][-window_minutes:]
        if len(recent) < 2:
            return 0.0
        return round((recent[-1].drum_fill_level - recent[0].drum_fill_level) / max(1, len(recent) - 1), 4)

    def cycle_duration_vs_expected_ratio(self, drum_id: str) -> float:
        """Ratio of THIS cycle's overall target duration to the nominal
        expected duration - the Abnormal Drum Cycle signal (stays ~1.0
        normally, moves well away from it when a phase was stretched/
        compressed - see simulator.DrumCycleSimulator)."""
        with self._lock:
            cycle = self._drum_cycles[drum_id]
        nominal = sum(config.NOMINAL_DRUM_PHASE_DURATIONS.values())
        return round(cycle.target_duration_minutes / nominal, 4) if nominal else 1.0


dcu_registry = DcuRegistry()


# Cycle ids belonging to the Golden Cycle candidate pool (see
# scripts/dcu/generate-golden-cycle) - inserted directly into Postgres by
# that offline generator script, entirely separate from anything the live
# tick loop produces. reset_live_simulation_data() below must never touch
# these (or dcu_golden_cycle's FK into dcu_drum_cycles breaks), and they're
# the only 'Completed' cycles that exist before any live cycle has actually
# finished a full run.
_GOLDEN_CANDIDATE_CYCLE_ID_PATTERN = '%-CYC-G%'


def reset_live_simulation_data() -> None:
    """Wipes DCU LIVE SIMULATION history only (telemetry, drum cycles, lab
    results, KPI history, alerts, ML predictions) so every real server
    startup begins from a clean slate - same spirit as Pharma's own startup
    (app.live.service.seed_default_batches(): never resumes in-memory state
    from Postgres, just starts fresh every process lifetime; Pharma's
    *historical* batch/timeseries tables are simply never wiped because its
    in-memory registry never tries to resume/reconcile against them either -
    there's nothing to collide with).

    Preserves:
      - dcu_units (unit IDENTITIES, including manually-created ones - only
        their simulation DATA is cleared, so a manually-created DCU still
        exists after a restart, just with a clean history)
      - dcu_golden_cycle and its 50-candidate pool in dcu_drum_cycles/
        dcu_telemetry/dcu_lab_results (cycle_id LIKE '%-CYC-G%') - the
        selected reference profile and the pool it was chosen from
      - every *_training_dataset table (dcu_fault_training_dataset,
        dcu_kpi_prediction_training_dataset, dcu_parameter_prediction_
        training_dataset) - offline ML training data, untouched by live
        simulation entirely

    CALL THIS ONLY FROM app.main's lifespan() at actual process startup -
    NEVER from seed_defaults(), a standalone script, or a test. A standalone
    script importing this module and calling it directly would wipe a
    separately-running live server's current simulation data out from under
    it (this exact mistake, via seed_defaults()'s own orphan-row cleanup,
    caused a live FK-violation incident during development - see this
    function's own careful non-involvement in seed_defaults() for why)."""
    with connection() as conn, conn.cursor() as cur:
        golden = _GOLDEN_CANDIDATE_CYCLE_ID_PATTERN
        cur.execute('DELETE FROM dcu_ml_predictions WHERE cycle_id IS NULL OR cycle_id NOT LIKE %s', (golden,))
        cur.execute('DELETE FROM dcu_telemetry WHERE cycle_id IS NULL OR cycle_id NOT LIKE %s', (golden,))
        cur.execute('DELETE FROM dcu_lab_results WHERE cycle_id NOT LIKE %s', (golden,))
        cur.execute('DELETE FROM dcu_drum_cycles WHERE cycle_id NOT LIKE %s', (golden,))
        cur.execute('DELETE FROM dcu_kpi_history')
        cur.execute('DELETE FROM dcu_alerts')
        conn.commit()
