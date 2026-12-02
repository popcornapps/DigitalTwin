# Single-container build: React frontend -> static build; FastAPI backend
# serves that build directly (see backend/app/main.py's STATIC_DIR mount) -
# same origin as the API, so the session cookie set by /api/auth/callback
# works with no cross-origin/proxy configuration needed in production.

# ---------- Frontend build ----------
# Note: previously pinned to `--platform=$BUILDPLATFORM` to avoid flaky
# QEMU-emulated esbuild runs on local cross-platform builds (Apple Silicon
# building for linux/amd64). Removed because ACR Tasks' pre-build dependency
# scanner can't parse a `--platform=` flag in a FROM line and fails the whole
# run with "unable to understand line ..." before the real build even
# starts. ACR's cloud build agents are native linux/amd64 already, so this
# doesn't reintroduce the QEMU issue there - only a risk for local
# `docker buildx build --platform linux/amd64` cross-builds on arm64 hosts.
FROM node:20-alpine AS frontend-build
WORKDIR /app/frontend
COPY frontend/package.json frontend/package-lock.json ./
RUN npm ci
COPY frontend/ ./
RUN npm run build

# ---------- Backend + ML model ----------
FROM python:3.14-slim AS backend
WORKDIR /app

# libgomp1: scikit-learn's compiled wheels need it (OpenMP) on Debian slim -
# without it, `import sklearn` fails at joblib.load() time.
# libpq-dev/build-essential: psycopg2-binary has no prebuilt wheel for this
# Python version yet, so pip compiles it from source - build-essential (not
# just gcc) is needed for the standard C headers (assert.h etc).
RUN apt-get update \
    && apt-get install -y --no-install-recommends libgomp1 libpq-dev build-essential \
    && rm -rf /var/lib/apt/lists/*

COPY backend/requirements.txt ./
RUN pip install --no-cache-dir -r requirements.txt

COPY backend/app ./app
COPY backend/data ./data

# Only the two models actually loaded at runtime (app/state.py,
# app/live/kpi_prediction_agent.py) - the plain (non-12param) siblings are
# unreferenced leftovers from an earlier cutover, not worth the extra ~430MB.
COPY backend/models/paracetamol_random_forest_12param.joblib \
     backend/models/paracetamol_random_forest_12param_manifest.json \
     backend/models/synthetic_kpi_random_forest_12param.joblib \
     backend/models/synthetic_kpi_random_forest_12param_manifest.json \
     ./models/

COPY --from=frontend-build /app/frontend/dist ./static

# Run as a non-root user: a code-exec or dependency vuln in the FastAPI/LLM
# stack then lands as an unprivileged user instead of root, containing the
# blast radius and making container escape harder. /app is chowned so the app
# can still read models/data and write any runtime files it needs.
RUN useradd --system --create-home --shell /usr/sbin/nologin appuser \
    && chown -R appuser:appuser /app
USER appuser

EXPOSE 8000

# Liveness: hit the real /api/health endpoint (app/main.py). Uses Python's
# stdlib rather than curl (not installed in the slim image). start-period gives
# the model load time to finish before failures count, so a slow cold start
# isn't mistaken for an unhealthy container.
HEALTHCHECK --interval=30s --timeout=5s --start-period=45s --retries=3 \
  CMD python -c "import urllib.request,sys; sys.exit(0 if urllib.request.urlopen('http://localhost:8000/api/health', timeout=4).status == 200 else 1)" || exit 1

CMD ["uvicorn", "app.main:app", "--host", "0.0.0.0", "--port", "8000"]
