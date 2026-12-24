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
| `DATABASE_URL` | `${{Postgres.DATABASE_URL}}` |
| `REDIS_URL` | `${{Redis.REDIS_URL}}` |

The signing secrets (`JWT_SECRET`, `INTERNAL_TOKEN`, `BETTER_AUTH_SECRET`) need no setup: on first boot the services generate random values and keep them in Postgres. To manage one yourself, set it here as a shared variable (e.g. `openssl rand -hex 32`) and it takes precedence.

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
KIMI_API_KEY=...                  # optional; or ANTHROPIC_API_KEY=sk-ant-... for Claude. See 3c
```

Only the api needs a public URL: **api → Settings → Networking → Generate Domain**. The api serves the web app and proxies `/sync` WebSockets to the sync instances over Railway's private network, so sync stays private.

Then add to the **api**: `BETTER_AUTH_URL=https://<your-api-domain>` (the exact public URL, no trailing slash). Sign-in cookies and OAuth redirects are built from it.

## 3b. Sign-in providers (optional, any subset)

Email and password always work. Each social provider switches on only when **both** its variables are set on the **api** service; its button then appears on the sign-in page and on the Account page ("Link another account").

Every provider needs this redirect (callback) URL, with the provider's name at the end:

```
https://<your-api-domain>/api/ba/callback/google
https://<your-api-domain>/api/ba/callback/github
https://<your-api-domain>/api/ba/callback/facebook
https://<your-api-domain>/api/ba/callback/microsoft
```

**Google** → `GOOGLE_CLIENT_ID`, `GOOGLE_CLIENT_SECRET`
1. https://console.cloud.google.com → create or pick a project.
2. **Google Auth Platform / OAuth consent screen**: user type External, app name Mirro, your email; scopes `email`, `profile`, `openid`. Publish the app (otherwise only listed test users can sign in).
3. **Clients → Create client → Web application**. Authorized JavaScript origin: `https://<your-api-domain>`. Authorized redirect URI: the Google callback above.
4. Copy the client ID and secret.

**GitHub** → `GITHUB_CLIENT_ID`, `GITHUB_CLIENT_SECRET`
1. GitHub → **Settings → Developer settings → OAuth Apps → New OAuth App**.
2. Homepage URL `https://<your-api-domain>`, Authorization callback URL: the GitHub callback above.
3. Register, then **Generate a new client secret**. Copy the client ID and secret.

**Facebook** → `FACEBOOK_CLIENT_ID` (the App ID), `FACEBOOK_CLIENT_SECRET` (the App Secret)
1. https://developers.facebook.com → **My Apps → Create App**, use case "Authenticate and request data from users with Facebook Login".
2. **Facebook Login → Settings → Valid OAuth Redirect URIs**: the Facebook callback above. Make sure the `email` permission is enabled.
3. **App settings → Basic**: copy App ID and App Secret; add a privacy policy URL (your repo README works).
4. Switch the app to **Live** mode, or only people with a role on the app can sign in.

**Microsoft** → `MICROSOFT_CLIENT_ID`, `MICROSOFT_CLIENT_SECRET` (optional `MICROSOFT_TENANT_ID`, default `common`)
1. https://portal.azure.com → **Microsoft Entra ID → App registrations → New registration**.
2. Supported account types: "Accounts in any organizational directory and personal Microsoft accounts". Redirect URI: platform **Web**, the Microsoft callback above.
3. Copy the **Application (client) ID**.
4. **Certificates & secrets → New client secret**; pick an expiry after 31 Jan and copy the secret's **Value** (not its ID).

**Linking several accounts to one user.** A signed-in user opens **Account** (their name in the top bar) and clicks "Link Google / GitHub / ...". After the provider's consent screen they come back with that account attached, and can then sign in with any linked account. Signing in for the first time with a provider whose verified email matches an existing, email-verified Mirro user also attaches to that user instead of creating a duplicate.

## 3c. The AI facilitator's model (optional)

Without a key the facilitator uses built-in rules. Add **one** key to the service that runs the worker (**worker**, or the single service of the cheaper option below):

| Model | Setting | Where the key comes from |
|---|---|---|
| Kimi K3.1 Pro, by card | `KIMI_API_KEY=sk-or-...` | https://openrouter.ai: buy credits, then create a key |
| Kimi K3.1 Pro, direct | `KIMI_API_KEY=...` | https://platform.kimi.ai/console/api-keys, after a top-up of at least $1. The smallest tier allows one request at a time |
| Claude | `ANTHROPIC_API_KEY=sk-ant-...` | https://platform.claude.com |

`AI_MODEL` changes the model, such as `kimi-k3.1-pro-highspeed` (`moonshotai/kimi-k3.1-pro` is the form OpenRouter uses) or `claude-haiku-5-5`. With both keys set, its name picks the provider; with both keys and no `AI_MODEL`, Kimi is used. `KIMI_BASE_URL` points at any other host that serves Kimi through the Messages API.

To check it, run the facilitator once on a board: the entry under **Recent runs** names the model that did the work. If it says "built-in rules", the call failed or no key was found, and the worker's log says which.

## 4. Check it

```bash
curl https://<your-api-domain>/api/health                      # {"ok":true}
curl -X POST https://<your-api-domain>/api/eval/session        # board_id and four tokens
MIRRO_URL=https://<your-api-domain> node tests/load/eval-load.js 400 40
MIRRO_URL=https://<your-api-domain> npx playwright test        # optional: browser tests against the deployment
```

Then open `https://<your-api-domain>`, create an account, and open the same board in two browsers.

## Web client on Vercel (optional)

The api serves the web client itself, so this is only needed to give the client its own address. Vercel then hosts the static files and nothing else; the api, sync, worker, Postgres and Redis stay where they are.

```
browser ── page, /api ──> Vercel ── /api forwarded ──> backend
browser ── live-editing WebSocket (/sync) ───────────> backend
```

`/api` goes through Vercel so that sign-in cookies belong to the address people see, which browsers accept, and so that the test hooks work on that address. The WebSocket goes straight to the backend, because Vercel does not document WebSockets through a forwarded path.

1. https://vercel.com/new → import this repo. Keep every build setting as it is; `vercel.mjs` sets them.
2. Add the environment variable `MIRRO_BACKEND_URL` = the backend's public `https://` address. It is read when Vercel builds, so **redeploy after changing it**. Without it the page loads, but nothing can sign in.
3. On the **api**, set `BETTER_AUTH_URL` to the Vercel production address (no trailing slash) and restart it. For the sign-in providers (3b), use the Vercel address in the callback URLs too.
4. Check: `curl https://<project>.vercel.app/api/health` answers `{"ok":true}`, and a board opened there shows "● Live".

Preview deployments have their own addresses, so signing in on one fails until its address is added to `TRUSTED_ORIGINS` on the api (comma-separated).

Sign-in attempts are limited per visitor using the `x-vercel-forwarded-for` header, which Vercel sets (then `x-real-ip`, which Railway overwrites with Vercel's address). Someone calling the backend's own address directly can forge the Vercel header, so attempts are also limited per account: 20 in 15 minutes, reset by a successful sign-in.

Everyone on one network shares an address, so each address gets 30 sign-ups and 10 sign-ins in 10 seconds, enough for a group to join together. Further sign-ups wait in line, up to 100 per address, and are let in two a second; the sign-up page shows each person their place. The line is kept in the api's memory, so restarting the api empties it.

## Deploying by itself from GitHub (optional)

With one key, GitHub updates the backend on every push to main and then tries the live site (`.github/workflows/deploy.yml`). Without the key, the workflow does nothing. It is written for the single service at the end of this page, named `mirro`.

1. Railway: open the project → **Settings → Tokens**, and create a token for the **production** environment. It works for that environment only.
2. GitHub: **Settings → Secrets and variables → Actions → New repository secret**, with the name `RAILWAY_TOKEN` and the token as its value. Never put the token in the code, because the repository is public.
3. **Actions → Deploy backend → Run workflow** deploys main now. After that, every push to main does it.

To stop it, delete the token in Railway.

## Keeping it up until the deadline

- Each service: **Settings → Deploy → Restart policy: Always**.
- Keep the plan funded; services stop when credit runs out.
- Leave `EVAL_HOOKS=1` on the api; graders need `POST /api/eval/session`.

## Cheaper option: one service

Run everything in one container (still separate processes) with Postgres and Redis alongside:

```
MIRRO_SERVICE=all
EVAL_HOOKS=1
DATABASE_URL=${{Postgres.DATABASE_URL}}
REDIS_URL=${{Redis.REDIS_URL}}
KIMI_API_KEY=...        # optional; or ANTHROPIC_API_KEY for Claude. See 3c
```

## Other hosts

Any host that runs Docker works (Render, Fly.io, a VM with `docker compose up`). Requirements: Postgres, Redis if more than one sync instance, WebSockets allowed on the api's public URL, and the env vars above.
