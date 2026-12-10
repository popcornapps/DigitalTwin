"""DCU's own independent tick loop - a second background asyncio task,
started alongside (not instead of) app.live.scheduler's, with its own
TICK_INTERVAL_SECONDS. No shared state, no shared imports with app.live.
"""
import asyncio
import logging

from app.dcu import alert_service, config, kpi_service
from app.dcu.registry import dcu_registry

logger = logging.getLogger(__name__)

# Persist a KPI snapshot every this many ticks (not every tick) - cheap
# in-memory reads but several small queries, no need to run it every
# simulated minute.
KPI_SNAPSHOT_EVERY_N_TICKS = 15

_tick_count = 0


async def _tick_loop() -> None:
    while True:
        await asyncio.sleep(config.TICK_INTERVAL_SECONDS)
        try:
            await _run_tick()
        except Exception:
            logging.exception('Unhandled error in DCU tick loop - this tick was skipped, loop continues')


async def _run_tick() -> None:
    global _tick_count
    completed = await asyncio.to_thread(dcu_registry.tick_all)
    for drum_id in completed:
        try:
            await asyncio.to_thread(dcu_registry.persist_completed_cycle, drum_id)
        except Exception:
            logging.exception('Failed to persist completed DCU cycle for %s - it stays Completed in memory only', drum_id)

    try:
        await asyncio.to_thread(dcu_registry.flush_continuous_telemetry)
    except Exception:
        logging.exception('Failed to flush DCU continuous (Furnace/Fractionator) telemetry')

    for drum_id in dcu_registry.all_drum_ids():
        try:
            await asyncio.to_thread(alert_service.check_entity, drum_id)
        except Exception:
            logging.exception('Failed to run DCU alert/ML check for %s - skipping it for this tick', drum_id)

    _tick_count += 1
    if _tick_count % KPI_SNAPSHOT_EVERY_N_TICKS == 0:
        try:
            await asyncio.to_thread(kpi_service.persist_snapshot)
        except Exception:
            logging.exception('Failed to persist DCU KPI snapshot')


def start() -> asyncio.Task:
    return asyncio.create_task(_tick_loop())
