"""The 6 agreed DCU KPIs, each via a simplified, documented formula - POC-
level, not a real refinery calculation. Independent of Pharma's
batch_kpis/kpi_prediction_agent - no shared code, no shared table.

- Fresh Feed Throughput: current furnace feed flow rate (a direct mass-flow
  reading, not an average).
- Coke Yield: coke_produced_tons / fresh_feed_processed_tons, averaged over
  the last RECENT_CYCLES_FOR_KPI_ROLLUP completed cycles - a true mass-
  balance ratio of two simulated quantities (see app.dcu.registry), NOT the
  1.6xCCR industry rule-of-thumb plugged in directly.
- Drum Cycle Time: average (completed_at - started_at) over recent completed
  cycles.
- Drum Utilization: average fraction of a cycle's minutes spent in the
  'filling' phase, over recent completed cycles (turnaround/decoking counted
  as non-utilized).
- Furnace Efficiency: simplified heat-balance ratio - see
  app.dcu.config's own comment on the two placeholder constants it uses.
- Coke Off-Spec Rate: % of recent completed cycles whose lab result came
  back off-spec.
"""
from datetime import date, datetime, time, timedelta, timezone

from app.db import connection
from app.dcu import config, registry
from app.dcu.registry import dcu_registry

PERIODS = ('month', 'day', 'shift')


def _to_local(moment: datetime) -> datetime:
    return moment + timedelta(minutes=config.PLANT_TIMEZONE_UTC_OFFSET_MINUTES)


def _to_utc(local_moment: datetime) -> datetime:
    return local_moment - timedelta(minutes=config.PLANT_TIMEZONE_UTC_OFFSET_MINUTES)


def _shift_date_and_label(local_now: datetime) -> tuple[date, str]:
    if config.DAY_SHIFT_START_HOUR <= local_now.hour < config.NIGHT_SHIFT_START_HOUR:
        return local_now.date(), config.DAY_SHIFT_LABEL
    # Night Shift crosses midnight - the pre-6AM continuation is attributed
    # to the PREVIOUS calendar day's shift, matching Pharma's own convention
    # (app.services.data_service._compute_buckets) exactly.
    shift_date = local_now.date() if local_now.hour >= config.NIGHT_SHIFT_START_HOUR else local_now.date() - timedelta(days=1)
    return shift_date, config.NIGHT_SHIFT_LABEL


def _period_bounds_utc(period: str, now_utc: datetime) -> tuple[datetime, datetime, str]:
    """Returns (start, end, label) in UTC for the CURRENT month/day/shift
    containing now_utc - mirrors Pharma's exact shift/day/month boundary
    convention (duplicated, not imported - see app.dcu.config's comment)."""
    local_now = _to_local(now_utc)
    if period == 'month':
        start_local = local_now.replace(day=1, hour=0, minute=0, second=0, microsecond=0)
        next_month, next_year = (1, start_local.year + 1) if start_local.month == 12 else (start_local.month + 1, start_local.year)
        end_local = start_local.replace(year=next_year, month=next_month)
        label = start_local.strftime('%Y-%m')
    elif period == 'day':
        start_local = local_now.replace(hour=0, minute=0, second=0, microsecond=0)
        end_local = start_local + timedelta(days=1)
        label = start_local.strftime('%Y-%m-%d')
    elif period == 'shift':
        shift_date, shift_label = _shift_date_and_label(local_now)
        shift_hour = config.DAY_SHIFT_START_HOUR if shift_label == config.DAY_SHIFT_LABEL else config.NIGHT_SHIFT_START_HOUR
        start_local = datetime.combine(shift_date, time(hour=shift_hour), tzinfo=local_now.tzinfo)
        end_local = start_local + timedelta(hours=12)
        label = f'{shift_date.strftime("%Y-%m-%d")} {shift_label}'
    else:
        raise ValueError(f"Unknown period {period!r} - must be one of {PERIODS}")
    return _to_utc(start_local), _to_utc(end_local), label




def fresh_feed_throughput_tph(unit_id: str | None = None) -> float | None:
    """Sums the current feed rate across every unit's furnace (or just one,
    if unit_id is given) - plant-wide throughput is the total across
    however many coker trains exist, not one hardcoded furnace."""
    units = [unit_id] if unit_id else dcu_registry.all_unit_ids()
    total, found = 0.0, False
    for uid in units:
        reading = dcu_registry.get_latest_reading(registry.furnace_id(uid))
        if reading and reading.furnace_feed_flow_rate is not None:
            total += reading.furnace_feed_flow_rate
            found = True
    return round(total, 2) if found else None


def furnace_efficiency_pct(unit_id: str | None = None) -> float | None:
    units = [unit_id] if unit_id else dcu_registry.all_unit_ids()
    values: list[float] = []
    for uid in units:
        reading = dcu_registry.get_latest_reading(registry.furnace_id(uid))
        if reading is None or reading.furnace_feed_flow_rate is None or not reading.fuel_gas_flow_rate:
            continue
        feed_kg_per_h = reading.furnace_feed_flow_rate * 1000.0
        delta_t = reading.furnace_outlet_temp - reading.furnace_inlet_temp
        heat_absorbed_kj_per_h = feed_kg_per_h * config.FEED_SPECIFIC_HEAT_KJ_PER_KG_C * delta_t
        heat_supplied_kj_per_h = reading.fuel_gas_flow_rate * config.FUEL_HEATING_VALUE_KJ_PER_NM3
        if heat_supplied_kj_per_h > 0:
            values.append(min(100.0, max(0.0, heat_absorbed_kj_per_h / heat_supplied_kj_per_h * 100.0)))
    if not values:
        return None
    return round(sum(values) / len(values), 2)


def _completed_cycles_query(
    *, limit: int | None = None, since_utc: datetime | None = None, until_utc: datetime | None = None,
    drum_id: str | None = None, unit_id: str | None = None,
) -> list[tuple]:
    """Shared query behind both the rolling ('last N cycles') and
    calendar-period ('this month/today/current shift') KPI views - only the
    selection criteria differ, the aggregation formulas below are identical
    either way."""
    query = (
        "SELECT cycle_id, drum_id, started_at, completed_at, target_duration_minutes, "
        "fresh_feed_processed_tons, coke_produced_tons, filling_start_minute, filling_end_minute "
        "FROM dcu_drum_cycles WHERE status = 'Completed' AND cycle_id NOT LIKE %s"
    )
    # The exclusion above is the Golden Cycle candidate pool (see
    # scripts/dcu/generate-golden-cycle) - synthetic, backdated rows inserted
    # directly into Postgres to support Golden Cycle selection, never
    # produced by the live tick loop. Without this exclusion, these KPI
    # rollups would silently average over synthetic reference data instead
    # of genuine completed live cycles (this WAS happening before every
    # 'Completed' cycle in the system was one of these candidates).
    conditions: list[str] = []
    params: tuple = ('%-CYC-G%',)
    if drum_id:
        conditions.append('drum_id = %s')
        params = (*params, drum_id)
    if unit_id:
        conditions.append('unit_id = %s')
        params = (*params, unit_id)
    if since_utc:
        conditions.append('completed_at >= %s')
        params = (*params, since_utc)
    if until_utc:
        conditions.append('completed_at < %s')
        params = (*params, until_utc)
    if conditions:
        query += ' AND ' + ' AND '.join(conditions)
    query += ' ORDER BY completed_at DESC'
    if limit:
        query += ' LIMIT %s'
        params = (*params, limit)
    with connection() as conn, conn.cursor() as cur:
        cur.execute(query, params)
        return cur.fetchall()


def _recent_completed_cycles(drum_id: str | None = None, unit_id: str | None = None) -> list[tuple]:
    return _completed_cycles_query(limit=config.RECENT_CYCLES_FOR_KPI_ROLLUP, drum_id=drum_id, unit_id=unit_id)


def _yield_from_cycles(cycles: list[tuple]) -> float | None:
    total_feed = sum(c[5] for c in cycles if c[5])
    total_coke = sum(c[6] for c in cycles if c[6])
    return round(total_coke / total_feed * 100.0, 2) if total_feed else None


def _cycle_time_from_cycles(cycles: list[tuple]) -> float | None:
    durations = [
        (completed_at - started_at).total_seconds() / 3600.0
        for _, _, started_at, completed_at, *_ in cycles if completed_at
    ]
    return round(sum(durations) / len(durations), 2) if durations else None


def _utilization_from_cycles(cycles: list[tuple]) -> float | None:
    """Filling-phase minutes / total cycle minutes, straight from each
    cycle's own filling_start_minute/filling_end_minute (written once at
    completion - see registry.persist_completed_cycle), not re-derived from
    dcu_telemetry (which has no phase column to group by). Cycles completed
    before this column existed have both as NULL and are simply excluded
    from the average, never a crash or a fabricated value."""
    ratios = [
        (filling_end - filling_start + 1) / target_duration_minutes
        for _, _, _, _, target_duration_minutes, _, _, filling_start, filling_end in cycles
        if filling_start is not None and filling_end is not None and target_duration_minutes
    ]
    return round(sum(ratios) / len(ratios) * 100.0, 2) if ratios else None


def _off_spec_rate_from_cycle_ids(cycle_ids: list[str]) -> float | None:
    if not cycle_ids:
        return None
    with connection() as conn, conn.cursor() as cur:
        cur.execute('SELECT off_spec FROM dcu_lab_results WHERE cycle_id = ANY(%s)', (cycle_ids,))
        rows = cur.fetchall()
    if not rows:
        return None
    off_spec_count = sum(1 for (off_spec,) in rows if off_spec)
    return round(off_spec_count / len(rows) * 100.0, 2)


def coke_yield_pct(drum_id: str | None = None, unit_id: str | None = None) -> float | None:
    return _yield_from_cycles(_recent_completed_cycles(drum_id, unit_id))


def drum_cycle_time_hours(drum_id: str | None = None, unit_id: str | None = None) -> float | None:
    return _cycle_time_from_cycles(_recent_completed_cycles(drum_id, unit_id))


def drum_utilization_pct(drum_id: str | None = None, unit_id: str | None = None) -> float | None:
    return _utilization_from_cycles(_recent_completed_cycles(drum_id, unit_id))


def coke_off_spec_rate_pct(drum_id: str | None = None, unit_id: str | None = None) -> float | None:
    return _off_spec_rate_from_cycle_ids([c[0] for c in _recent_completed_cycles(drum_id, unit_id)])


def kpi_for_period(period: str, unit_id: str | None = None) -> dict:
    """All 4 cycle-completion-based KPIs for the CURRENT month/day/shift
    (calendar-anchored, not 'last N cycles' like the rolling versions above).
    Fresh Feed Throughput and Furnace Efficiency are instantaneous live
    readings, not cycle-completion-based, so they have no period variant."""
    start_utc, end_utc, label = _period_bounds_utc(period, datetime.now(timezone.utc))
    cycles = _completed_cycles_query(since_utc=start_utc, until_utc=end_utc, unit_id=unit_id)
    cycle_ids = [c[0] for c in cycles]
    return {
        'period_label': label,
        'cycle_count': len(cycles),
        'coke_yield_pct': _yield_from_cycles(cycles),
        'drum_cycle_time_hours': _cycle_time_from_cycles(cycles),
        'drum_utilization_pct': _utilization_from_cycles(cycles),
        'coke_off_spec_rate_pct': _off_spec_rate_from_cycle_ids(cycle_ids),
    }


def plant_wide_snapshot(unit_id: str | None = None) -> dict:
    """With unit_id=None, this is the whole-plant rollup across every DCU
    unit; with a unit_id, it's that one unit's own rollup."""
    return {
        'fresh_feed_throughput_tph': fresh_feed_throughput_tph(unit_id),
        'coke_yield_pct': coke_yield_pct(unit_id=unit_id),
        'drum_cycle_time_hours': drum_cycle_time_hours(unit_id=unit_id),
        'drum_utilization_pct': drum_utilization_pct(unit_id=unit_id),
        'furnace_efficiency_pct': furnace_efficiency_pct(unit_id),
        'coke_off_spec_rate_pct': coke_off_spec_rate_pct(unit_id=unit_id),
    }


def per_drum_snapshot(drum_id: str) -> dict:
    return {
        'coke_yield_pct': coke_yield_pct(drum_id),
        'drum_cycle_time_hours': drum_cycle_time_hours(drum_id),
        'drum_utilization_pct': drum_utilization_pct(drum_id),
        'coke_off_spec_rate_pct': coke_off_spec_rate_pct(drum_id),
    }


def persist_snapshot() -> None:
    """Writes one whole-plant row, one per-unit row, and one per-drum row to
    dcu_kpi_history - called periodically by app.dcu.scheduler, not every
    tick. unit_id/drum_id are both NULL on the whole-plant row, drum_id is
    NULL on a per-unit row, and unit_id is always set on a per-drum row."""
    now = datetime.now(timezone.utc)
    plant = plant_wide_snapshot()
    rows = [(
        now, 'live_tick', None, None, plant['fresh_feed_throughput_tph'], plant['coke_yield_pct'],
        plant['drum_cycle_time_hours'], plant['drum_utilization_pct'], plant['furnace_efficiency_pct'],
        plant['coke_off_spec_rate_pct'],
    )]
    for unit_id in dcu_registry.all_unit_ids():
        unit = plant_wide_snapshot(unit_id)
        rows.append((
            now, 'live_tick', unit_id, None, unit['fresh_feed_throughput_tph'], unit['coke_yield_pct'],
            unit['drum_cycle_time_hours'], unit['drum_utilization_pct'], unit['furnace_efficiency_pct'],
            unit['coke_off_spec_rate_pct'],
        ))
    for drum_id in dcu_registry.all_drum_ids():
        drum = per_drum_snapshot(drum_id)
        rows.append((
            now, 'live_tick', registry.unit_of(drum_id), drum_id, None, drum['coke_yield_pct'],
            drum['drum_cycle_time_hours'], drum['drum_utilization_pct'], None, drum['coke_off_spec_rate_pct'],
        ))
    with connection() as conn, conn.cursor() as cur:
        cur.executemany(
            'INSERT INTO dcu_kpi_history (computed_at, period_type, unit_id, drum_id, fresh_feed_throughput_tph, '
            'coke_yield_pct, drum_cycle_time_hours, drum_utilization_pct, furnace_efficiency_pct, coke_off_spec_rate_pct) '
            'VALUES (%s,%s,%s,%s,%s,%s,%s,%s,%s,%s)',
            rows,
        )
        conn.commit()
