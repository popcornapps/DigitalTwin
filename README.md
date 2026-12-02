# PharmaTwin — Digital Twin Platform

A digital-twin platform for pharmaceutical batch manufacturing (paracetamol
process). It simulates live batches, predicts process-parameter deviations and
KPIs with trained ML models, raises operator-facing alerts with LLM-authored
reasoning, and exposes an AI Copilot for natural-language questions over the
running plant.

> **Docs:** architecture & formulas live in the two root PDFs
> (`PharmaTwin-Digital-Twin-Platform-Overview.pdf`,
> `PharmaTwin-Formulas-Reference.pdf`). Deploy/rollback steps are in
> [`docs/ROLLBACK.md`](docs/ROLLBACK.md).

## Architecture at a glance

```
┌────────────────────┐        /api/*        ┌─────────────────────────────┐
│  React + Vite SPA  │  ───────────────────▶│  FastAPI backend (uvicorn)  │
│  (frontend/)       │   session cookie      │  (backend/app/)             │
│                    │◀───────────────────── │                             │
└────────────────────┘   serves built SPA    │  • routers/   HTTP API      │
                                              │  • live/      sim + agents  │
   In production the backend ALSO serves the  │  • copilot/   RAG chat      │
   built SPA (same origin, one container).    │  • services/  data access   │
                                              └──────────────┬──────────────┘
                                                             │
                   ┌─────────────────────────────────────────┼───────────────┐
                   ▼                      ▼                    ▼               ▼
             PostgreSQL          Azure OpenAI           Microsoft Entra   Langfuse
          (batches, KPIs,     (deviation / KPI /      ID (login/OAuth)   (LLM tracing,
           alerts, training)   copilot reasoning;                          optional)
                               falls back to a
                               deterministic path
                               if unconfigured)
```

- **Live plane** (`backend/app/live/`): a per-batch simulator, a scheduler that
  ticks it, ML bridges to the trained models, and the deviation / KPI reasoning
  agents.
- **Copilot** (`backend/app/copilot/`): a read-only LangChain agent answering
  questions via tools over the live/alert data.
- **Models** (`backend/models/`): the **12-parameter** RandomForest models are
  the single source of truth (the 4-parameter ones are deprecated leftovers).

## Prerequisites

- Python **3.12** (the `backend/.venv` here is 3.14; the Docker image pins a
  Python base — 3.12 is recommended for prebuilt wheels)
- Node **20+**
- A PostgreSQL database
- (Optional) Azure OpenAI, Microsoft Entra, and Langfuse credentials — without
  them the app still runs: LLM reasoning falls back to a deterministic path and
  auth/tracing degrade gracefully per `.env.example`.

## Local development

### 1. Backend

```bash
cd backend
cp .env.example .env            # then fill in DATABASE_URL (+ Azure/Entra if used)
python -m venv .venv && source .venv/bin/activate
pip install -r requirements.txt

# One-time: create the local database + load schema/data
python scripts/postgres-migration/setup_local_db.py

# Run (http://localhost:8000, /api/* + the health check at /api/health)
uvicorn app.main:app --port 8000 --reload
```

### 2. Frontend

```bash
cd frontend
npm install
npm run dev        # http://localhost:5173, proxies /api -> http://localhost:8000
```

Open http://localhost:5173.

### Key environment variables

See `backend/.env.example` for the fully-annotated list. The important ones:

| Var | Purpose |
|-----|---------|
| `DATABASE_URL` | Postgres connection string (**required**) |
| `AZURE_OPENAI_*` | Azure OpenAI endpoint/key/deployment (LLM reasoning; optional) |
| `ENTRA_*` | Microsoft Entra ID OAuth (login; optional for local) |
| `COOKIE_SECURE` | `true` in any HTTPS env (default); `false` only for local http |
| `LIVE_BATCH_SPEED_PROFILE` | `demo` or `accelerated` simulation pace |
| `LANGFUSE_*` | LLM observability (optional) |

## Tests

```bash
# Backend
cd backend && python -m unittest discover -s tests

# Frontend
cd frontend && npx tsc --noEmit && npm run lint && npm run build
```

CI (`.github/workflows/ci.yml`) runs all of the above plus a Docker build on
every push/PR.

## Production build & deploy

The whole app ships as one container (backend serves the built SPA):

```bash
docker build -t pharmatwin .
```

Deploy and rollback on Azure Container Apps are documented in
[`docs/ROLLBACK.md`](docs/ROLLBACK.md).

## Repository layout

```
backend/
  app/            FastAPI app: routers, live/, copilot/, services/, schemas/
  scripts/        offline ML: data generation, training, evaluation, migration
  models/         trained .joblib models (+ manifests)
  data/           reference datasets / manifests
  tests/          backend tests
frontend/
  src/            React app: pages/, components/, context/, lib/
Dockerfile        single-container build (frontend build -> backend image)
docs/ROLLBACK.md  deploy + rollback runbook
```
