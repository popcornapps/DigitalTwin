"""THE single shared 'what should this parameter be reading right now'
lookup for DCU - replaces two previously-separate, inconsistent mechanisms:

1. app.dcu.registry.get_golden_context(), which re-simulated a live,
   fault-free 'twin' of the CURRENT drum's own cycle, fresh, every call -
   meant "what would THIS drum read if nothing were wrong", not "what did
   the best cycle ever recorded actually read".
2. app.dcu.config.PARAMETER_REFERENCE_RANGE, a hand-written static range
   used only by the Golden Cycle page, disconnected from anything else.

Both are retired in favor of one real, stored dataset: the single
automatically-selected Golden Cycle's own actual recorded sensor readings
(dcu_telemetry rows for its cycle_id, which already span its FULL duration -
every phase, every minute, all 12 parameters - see
backend/scripts/dcu/generate-golden-cycle/generate_dcu_golden_cycle.py).

Matching is done by PHASE-RELATIVE PROGRESS, not raw elapsed_minutes: a
current cycle's own phase durations are jittered (+/-10%, or far more under
an 'Abnormal Drum Cycle' fault) and will rarely line up minute-for-minute
with the Golden Cycle's own timing. Instead, "35% through filling" on the
live cycle is matched against "35% through filling" on the Golden Cycle,
wherever that lands in ITS timeline. cooling/decoking/inspection are merged
into one 'post_steam_out' bucket for this matching (see
schema_dcu_golden_cycle_reference.sql's docstring for why: those three
phases are not distinguishable from sensor data in this simulator).

Reused by:
- app.dcu.alert_service.classify()'s baseline (parameter-deviation alerts
  and Process Monitoring's live overlay line both come from the same call)
- app.dcu.dcu_llm_agent's reasoning prompts inherit this automatically, since
  they're only ever handed whatever baseline alert_service already resolved
- the Golden Cycle page's "Reference Range" table (per-phase, not just
  filling - see app.dcu.golden_cycle_reference_range)

KPI-level comparisons (Coke Yield/Utilization/Efficiency/etc. vs the Golden
Cycle, 5%/15% thresholds) are NOT part of this module - those already read
directly from dcu_golden_cycle's own KPI columns and were never duplicated.
"""
from app.db import connection
from app.dcu import config

PHASE_ORDER = ('warm_up', 'filling', 'steam_out', 'post_steam_out')


def _golden_cycle_row() -> dict | None:
    with connection() as conn, conn.cursor() as cur:
        cur.execute('SELECT cycle_id, phase_boundaries FROM dcu_golden_cycle ORDER BY id DESC LIMIT 1')
        row = cur.fetchone()
    if row is None or row[1] is None:
        return None
    return {'cycle_id': row[0], 'phase_boundaries': row[1]}


def _phase_bounds(boundaries: dict, phase: str) -> tuple[int, int] | None:
    """Start/end minute of `phase` within `boundaries` - accepts either the
    live simulator's full 6-key shape (warm_up_end..inspection_end) or the
    golden cycle's stored merged 4-bucket shape (..steam_out_end,
    post_steam_out_end); either way cooling/decoking/inspection collapse
    into one post_steam_out span, so both sides are always compared on the
    same 4-phase basis."""
    warm_up_end = boundaries.get('warm_up_end')
    filling_end = boundaries.get('filling_end')
    steam_out_end = boundaries.get('steam_out_end')
    post_steam_out_end = boundaries.get('post_steam_out_end') or boundaries.get('inspection_end')
    if warm_up_end is None or filling_end is None or steam_out_end is None or post_steam_out_end is None:
        return None
    bounds = {
        'warm_up': (0, warm_up_end),
        'filling': (warm_up_end, filling_end),
        'steam_out': (filling_end, steam_out_end),
        'post_steam_out': (steam_out_end, post_steam_out_end),
    }
    return bounds.get(phase)


def locate(current_boundaries: dict, elapsed_minutes: float) -> tuple[str, float] | None:
    """Which phase `elapsed_minutes` falls in (on THIS cycle's own timeline)
    and how far through that phase it is, as a 0.0-1.0 fraction. Returns
    None once the cycle has run past its own boundaries entirely."""
    for phase in PHASE_ORDER:
        bounds = _phase_bounds(current_boundaries, phase)
        if bounds is None:
            return None
        start, end = bounds
        if elapsed_minutes < end:
            duration = max(1, end - start)
            fraction = max(0.0, min(1.0, (elapsed_minutes - start) / duration))
            return phase, fraction
    return None


def _golden_minute_for(golden_boundaries: dict, phase: str, fraction: float) -> int | None:
    bounds = _phase_bounds(golden_boundaries, phase)
    if bounds is None:
        return None
    start, end = bounds
    minute = round(start + fraction * max(1, end - start))
    return max(0, min(minute, end - 1))


def get_reference_series(current_boundaries: dict, elapsed_minutes_list: list[int]) -> dict[int, dict[str, float]]:
    """Batch version of get_reference_reading - resolves EVERY requested
    minute's (phase, fraction) in plain Python first, then fetches all the
    distinct golden-cycle minutes actually needed in ONE query, instead of
    one DB round-trip per minute. Used to backfill a whole chart's worth of
    history at once (see the /entities/{id}/golden-context endpoint) rather
    than one point per live poll."""
    golden = _golden_cycle_row()
    if golden is None:
        return {}

    resolved: dict[int, int | None] = {}
    for m in elapsed_minutes_list:
        located = locate(current_boundaries, m)
        if located is None:
            resolved[m] = None
            continue
        phase, fraction = located
        resolved[m] = _golden_minute_for(golden['phase_boundaries'], phase, fraction)

    needed = sorted({gm for gm in resolved.values() if gm is not None})
    if not needed:
        return {}

    with connection() as conn, conn.cursor() as cur:
        cur.execute(
            f"SELECT elapsed_minutes, {', '.join(config.ALL_PARAMETER_KEYS)} FROM dcu_telemetry "
            'WHERE cycle_id = %s AND elapsed_minutes = ANY(%s)',
            (golden['cycle_id'], needed),
        )
        rows = cur.fetchall()

    # Multiple dcu_telemetry ROWS share the same elapsed_minutes here - one
    # per entity (drum/furnace/fractionator), each with only its own columns
    # populated - so merge (update), never overwrite, across rows for the
    # same minute.
    by_golden_minute: dict[int, dict[str, float]] = {}
    for row in rows:
        bucket = by_golden_minute.setdefault(row[0], {})
        bucket.update({key: value for key, value in zip(config.ALL_PARAMETER_KEYS, row[1:]) if value is not None})

    return {m: by_golden_minute[gm] for m, gm in resolved.items() if gm is not None and gm in by_golden_minute}


def get_reference_reading(current_boundaries: dict, elapsed_minutes: float) -> dict[str, float] | None:
    """THE shared lookup: given the CURRENT cycle's own phase boundaries and
    its current elapsed_minutes, returns the Golden Cycle's real, actually-
    recorded reading for every parameter at the equivalent phase-relative
    point - never an average, never a live re-simulation. Returns None if
    there's no Golden Cycle on record yet, or the current cycle has already
    run past where phase-relative matching is meaningful."""
    minute = round(elapsed_minutes)
    return get_reference_series(current_boundaries, [minute]).get(minute)


def get_reference_value(current_boundaries: dict, elapsed_minutes: float, parameter: str) -> float | None:
    """Single-parameter convenience wrapper around get_reference_reading."""
    reading = get_reference_reading(current_boundaries, elapsed_minutes)
    return reading.get(parameter) if reading else None


def get_phase_range(phase: str) -> dict[str, tuple[float, float]] | None:
    """Real min/max per parameter, straight from the Golden Cycle's own
    recorded telemetry across the given phase - used by the Golden Cycle
    page's reference-range table. Replaces the earlier hand-written static
    config.PARAMETER_REFERENCE_RANGE (an illustrative guess, disconnected
    from this same cycle's own data) now that the real per-minute dataset
    this phase spans is already being used as the shared reference
    everywhere else."""
    golden = _golden_cycle_row()
    if golden is None:
        return None
    bounds = _phase_bounds(golden['phase_boundaries'], phase)
    if bounds is None:
        return None
    start, end = bounds

    columns = ', '.join(f'min({key}), max({key})' for key in config.ALL_PARAMETER_KEYS)
    with connection() as conn, conn.cursor() as cur:
        cur.execute(
            f'SELECT {columns} FROM dcu_telemetry WHERE cycle_id = %s AND elapsed_minutes >= %s AND elapsed_minutes < %s',
            (golden['cycle_id'], start, end),
        )
        row = cur.fetchone()
    if row is None:
        return None

    ranges: dict[str, tuple[float, float]] = {}
    for i, key in enumerate(config.ALL_PARAMETER_KEYS):
        lo, hi = row[2 * i], row[2 * i + 1]
        if lo is not None and hi is not None:
            ranges[key] = (lo, hi)
    return ranges or None
