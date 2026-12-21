# Deploying Mirro on Railway

One Docker image serves every service; the `MIRRO_SERVICE` variable picks which one a Railway service runs. The setup below is the full architecture: api, two sync instances, worker, Postgres and Redis. A cheaper single-service option is at the end.

Railway's free trial credit runs out quickly with six services, so put the project on a paid plan (Hobby) if the deployment must stay up for weeks. Check current pricing at https://railway.com/pricing.

## 1. Create the project and databases

1. Push this repo to GitHub (public).
2. In Railway: **New Project → Deploy from GitHub repo →** pick the repo. This first service becomes `api` (rename it in its Settings).
3. In the project canvas: **+ Create → Database → PostgreSQL**, then **+ Create → Database → Redis**.

## 2. Shared variables

Project **Settings → Shared Variables**, add:

| Name | Value |
|---|---|
| `JWT_SECRET` | a long random string (e.g. `openssl rand -hex 32`) |
| `INTERNAL_TOKEN` | another long random string |
| `DATABASE_URL` | `${{Postgres.DATABASE_URL}}` |
| `REDIS_URL` | `${{Redis.REDIS_URL}}` |

Then share them with every Mirro service (each service's **Variables → Shared variables**).

## 3. Services

Create three more services from the same repo (**+ Create → GitHub Repo**) and name them `sync-a`, `sync-b` and `worker`. Railway builds the `Dockerfile` automatically.

Per-service variables:

**sync-a** and **sync-b**
```
MIRRO_SERVICE=sync
PORT=4001
```

**api**
```
MIRRO_SERVICE=api
EVAL_HOOKS=1
SYNC_INTERNAL_URLS=http://${{sync-a.RAILWAY_PRIVATE_DOMAIN}}:4001,http://${{sync-b.RAILWAY_PRIVATE_DOMAIN}}:4001
```
(Railway injects `PORT` for the api; don't set it.)

**worker**
```
MIRRO_SERVICE=worker
SYNC_INTERNAL_URLS=http://${{sync-a.RAILWAY_PRIVATE_DOMAIN}}:4001,http://${{sync-b.RAILWAY_PRIVATE_DOMAIN}}:4001
ANTHROPIC_API_KEY=sk-ant-...      # optional; without it the AI uses built-in heuristics
```

Only the api needs a public URL: **api → Settings → Networking → Generate Domain**. The api serves the web app and proxies `/sync` WebSockets to the sync instances over Railway's private network, so sync stays private.

## 4. Check it

```bash
curl https://<your-api-domain>/api/health                      # {"ok":true}
curl -X POST https://<your-api-domain>/api/eval/session        # board_id and four tokens
MIRRO_URL=https://<your-api-domain> node tests/load/eval-load.js 400 40
MIRRO_URL=https://<your-api-domain> npx playwright test        # optional: browser tests against the deployment
```

Then open `https://<your-api-domain>`, create an account, and open the same board in two browsers.

## Keeping it up until the deadline

- Each service: **Settings → Deploy → Restart policy: Always**.
- Keep the plan funded; services stop when credit runs out.
- Leave `EVAL_HOOKS=1` on the api; graders need `POST /api/eval/session`.

## Cheaper option: one service

Run everything in one container (still separate processes) with Postgres and Redis alongside:

```
MIRRO_SERVICE=all
EVAL_HOOKS=1
JWT_SECRET=...  INTERNAL_TOKEN=...
DATABASE_URL=${{Postgres.DATABASE_URL}}
REDIS_URL=${{Redis.REDIS_URL}}
ANTHROPIC_API_KEY=...   # optional
```

## Other hosts

Any host that runs Docker works (Render, Fly.io, a VM with `docker compose up`). Requirements: Postgres, Redis if more than one sync instance, WebSockets allowed on the api's public URL, and the env vars above.
