# Deploy & Rollback Runbook

PharmaTwin runs as a single container on **Azure Container Apps**. The backend
(FastAPI) also serves the built frontend, so one image is the whole app.

| Thing | Value |
|-------|-------|
| Resource group | `Digital-Twin-RG` |
| Container App | `digitaltwin-app` |
| Container registry | `digitaltwinacr2026` |

> Deploys are **manual and operator-run** — CI (`.github/workflows/ci.yml`)
> only tests/builds; it does not deploy.

## Build & push an image

Tag every image with the git SHA so each deploy is traceable and rollback is
unambiguous. Never rely on `:latest`.

```bash
SHA=$(git rev-parse --short HEAD)
az acr build -r digitaltwinacr2026 -t pharmatwin:$SHA .
```

## Deploy a new revision

```bash
az containerapp update \
  -n digitaltwin-app -g Digital-Twin-RG \
  --image digitaltwinacr2026.azurecr.io/pharmatwin:$SHA
```

Container Apps creates a **new revision** and shifts traffic to it. The previous
revision is retained (not deleted), which is what makes rollback instant.

## Roll back (fast path)

List revisions, newest first, and send 100% of traffic back to the last known
good one:

```bash
# See recent revisions and their active/health state
az containerapp revision list \
  -n digitaltwin-app -g Digital-Twin-RG \
  --query "[].{name:name, created:properties.createdTime, active:properties.active}" -o table

# Point all traffic at the previous good revision
az containerapp ingress traffic set \
  -n digitaltwin-app -g Digital-Twin-RG \
  --revision-weight <previous-good-revision-name>=100
```

Rollback is a traffic switch to an image that already built and ran — no
rebuild needed. If instead you want to redeploy a specific old image tag,
re-run the **Deploy** step above with that `$SHA`.

## After any deploy — verify

```bash
# Health endpoint should return 200 (same endpoint the container HEALTHCHECK uses)
curl -fsS https://<app-fqdn>/api/health && echo " OK"
```

Get `<app-fqdn>` from:

```bash
az containerapp show -n digitaltwin-app -g Digital-Twin-RG \
  --query properties.configuration.ingress.fqdn -o tsv
```

## Notes / gotchas

- **Sessions are in-memory** (single process). Any new revision/restart logs
  everyone out — expected until sessions move to a shared store (tech-debt I1).
- **`COOKIE_SECURE` must be `true`** in this HTTPS environment (the code now
  defaults to `true`; don't override it to `false` here).
- Secrets (`AZURE_OPENAI_*`, `ENTRA_*`, `DATABASE_URL`, `LANGFUSE_*`) are
  Container App environment variables, not baked into the image.
