import asyncio
import logging
from contextlib import asynccontextmanager
from pathlib import Path

from fastapi import Depends, FastAPI, HTTPException

# Without this, only WARNING+ ever reaches the console (uvicorn's own default
# logging config never touches the root logger) - the AI Copilot's per-query
# timing logs (app.copilot.llm_agent) are INFO level, so they'd silently
# never show up without this.
logging.basicConfig(level=logging.INFO, format='%(asctime)s %(levelname)s %(name)s: %(message)s')

from app.logging_filters import SuppressHighFrequencyAccessLogs, suppress_sklearn_parallel_warning

suppress_sklearn_parallel_warning()
logging.getLogger('uvicorn.access').addFilter(SuppressHighFrequencyAccessLogs())
from fastapi.middleware.cors import CORSMiddleware
from fastapi.responses import FileResponse
from fastapi.staticfiles import StaticFiles

from app.auth import get_current_user
from app.config import CORS_ORIGINS
from app.dcu import scheduler as dcu_scheduler
from app.dcu.registry import dcu_registry, reset_live_simulation_data
from app.live import scheduler as live_scheduler
from app.live import service as live_service
from app.routers import alerts, auth as auth_router, batch_kpis, batches, copilot, dcu as dcu_router, kpi_prediction, live_batches, parameters, settings
from app.state import app_state

# Populated only in the single-container Docker build (see Dockerfile), which
# copies the built frontend here - absent in local dev, where the frontend
# runs on its own Vite dev server instead.
STATIC_DIR = Path(__file__).resolve().parents[1] / 'static'


@asynccontextmanager
async def lifespan(_app: FastAPI):
    app_state.load()  # model (~400MB) + reference data loaded once, held for the process lifetime
    live_service.seed_default_batches()  # 4 default running batches, spread across old + new parameters
    tick_task = live_scheduler.start()
    # Clears previous live DCU simulation data (telemetry/cycles/KPI history/
    # alerts/ML predictions) before reseeding - same "start fresh every real
    # process lifetime" spirit as seed_default_batches() above. Preserves the
    # Golden Cycle, its candidate pool, DCU unit identities, and every ML
    # training dataset - see reset_live_simulation_data's own docstring. Only
    # ever called from here (real server startup), never from seed_defaults()
    # itself or any standalone script/test.
    reset_live_simulation_data()
    dcu_registry.seed_defaults()  # Furnace-01, Fractionator-01, Drum-A, Drum-B - independent of the Pharma seeding above
    dcu_tick_task = dcu_scheduler.start()
    yield
    tick_task.cancel()
    dcu_tick_task.cancel()
    try:
        await tick_task
    except asyncio.CancelledError:
        pass
    try:
        await dcu_tick_task
    except asyncio.CancelledError:
        pass


app = FastAPI(title='PharmaTwin Deviation Prediction API', lifespan=lifespan)

app.add_middleware(
    CORSMiddleware,
    allow_origins=CORS_ORIGINS,
    # POST endpoints that send a JSON body (e.g. AI mode toggle) trigger a
    # CORS preflight, unlike the existing no-body POSTs (acknowledge/reject/
    # stop) which qualify as "simple requests" and skip preflight entirely -
    # 'GET' alone let those slip through unnoticed until this one needed it.
    # 'DELETE' added for DELETE /api/live-batches/{id} - without it the
    # browser blocks the request at the CORS preflight, even though curl
    # (which doesn't enforce CORS) calls it fine.
    allow_methods=['GET', 'POST', 'DELETE'],
    allow_headers=['*'],
    # Defense-in-depth only, not what makes the session cookie work in dev -
    # the Vite dev-server proxy (frontend/vite.config.ts) makes the browser
    # see frontend+backend as one origin, so the real auth flow never
    # actually needs a cross-origin credentialed request. This just covers
    # anyone hitting the backend directly, bypassing the proxy.
    allow_credentials=True,
)

app.include_router(auth_router.router)

protected = [Depends(get_current_user)]

app.include_router(batches.router, dependencies=protected)
app.include_router(parameters.router, dependencies=protected)
app.include_router(batch_kpis.router, dependencies=protected)
app.include_router(live_batches.router, dependencies=protected)
app.include_router(alerts.router, dependencies=protected)
app.include_router(settings.router, dependencies=protected)
app.include_router(kpi_prediction.router, dependencies=protected)
app.include_router(copilot.router, dependencies=protected)
app.include_router(dcu_router.router, dependencies=protected)


@app.get('/api/health')
def health():
    return {'status': 'ok', 'model_loaded': app_state.model is not None, 'test_batches': len(app_state.test_batch_ids)}


if STATIC_DIR.is_dir():
    app.mount('/assets', StaticFiles(directory=STATIC_DIR / 'assets'), name='assets')

    # Catch-all for client-side routes (e.g. a hard refresh on /batch-explorer)
    # - React Router handles the path once index.html loads, so every
    # non-API, non-asset GET just gets served the same shell. Registered
    # last so it never shadows the /api/* routers or /assets above - but a
    # path that STARTS WITH 'api/' and still reaches here is a genuinely
    # unmatched API route (typo'd, deprecated, removed), not a client-side
    # page - serving the SPA shell for that would silently return 200 HTML
    # instead of a real 404, which can fool a client that only checks
    # response.ok, or an uptime monitor hitting a stale endpoint.
    @app.get('/{full_path:path}')
    def spa_shell(full_path: str):
        if full_path == 'api' or full_path.startswith('api/'):
            raise HTTPException(status_code=404, detail=f"'/{full_path}' is not a known API route")
        return FileResponse(STATIC_DIR / 'index.html')
