# Local development services

Postgres 16 and Redis for a laptop. Nothing here is a production deploy. The app's jobs stay on Postgres (`pg-boss`). Redis is started so a local process can reach it, and the application does not read `REDIS_URL` today (auth rate limits use the `rate_limits` table).

## What you need

Node 22+, pnpm 10, and Docker with Compose v2. The Compose file publishes:

| Service | Image | Host address |
|---|---|---|
| Postgres 16 | `postgres:16` | `127.0.0.1:5432` |
| Redis 7.2.4 | `redis:7.2.4-alpine` | `127.0.0.1:6379` |

Both ports are bound to loopback. They are not reachable from other machines. Redis 7.2.4 is pinned because that release is BSD-3-Clause; later Redis 7.4 builds use a different license (see `docs/research/license-register.md`).

## Start

From the repo root:

```bash
cp .env.example .env
```

Set `POSTGRES_PASSWORD` in `.env` to a local password (`openssl rand -base64 24`). `.env` is gitignored. Compose refuses to start Postgres if that variable is missing, and the password is not stored in `docker-compose.yml`.

```bash
docker compose up -d
docker compose ps
```

On the first start, Postgres runs `scripts/setup-local-db.sql` and creates:

- roles `wos_owner` / `app_user` (local passwords in that script)
- databases `wos_dev`, `wos_test`, `wos_e2e`

## Point the app at them

Use `127.0.0.1`, not `localhost`. Compose listens on IPv4 loopback only, and `localhost` may resolve to IPv6.

```bash
DATABASE_URL=postgres://app_user:app_dev_pw@127.0.0.1:5432/wos_dev
DATABASE_URL_OWNER=postgres://wos_owner:owner_dev_pw@127.0.0.1:5432/wos_dev
DATABASE_URL_ADMIN=postgres://postgres:<POSTGRES_PASSWORD>@127.0.0.1:5432/wos_dev
```

Replace `<POSTGRES_PASSWORD>` with the value from `.env`. The admin URL is the superuser, used only by the lost-routine reconciler. Do not give it to the web process in any shared environment.

`app_dev_pw` and `owner_dev_pw` are the local role passwords created by `scripts/setup-local-db.sql`. They are not the Docker superuser password.

Next.js reads `apps/web/.env.local`. `pnpm db:migrate` and `pnpm --filter @wos/web worker` do not load that file; export the variables in those shells (or prefix the command).

```bash
cp .env.example apps/web/.env.local
# edit BETTER_AUTH_SECRET, WOS_SECRETS_KEY, and DATABASE_URL_ADMIN
pnpm install
DATABASE_URL_OWNER=postgres://wos_owner:owner_dev_pw@127.0.0.1:5432/wos_dev pnpm db:migrate
pnpm --filter @wos/web dev
```

Worker, second terminal, with the same variables exported: `pnpm --filter @wos/web worker`.

Redis is optional. If you run a local client against it:

```bash
REDIS_URL=redis://127.0.0.1:6379
```

No application code reads that variable. There is no Redis password because the port is loopback-only.

Tests use `wos_test`. The checked-in defaults for the app role and the owner role already match the init script. The admin default has no password, so point it at the Compose superuser:

```bash
export TEST_DATABASE_URL_ADMIN="postgres://postgres:${POSTGRES_PASSWORD}@127.0.0.1:5432/wos_test"
pnpm test
pnpm test:isolation
```

Do not set these URLs to a hosted database.

## Stop

```bash
docker compose stop
```

Data stays in the `scout_os_postgres` volume. Start again with `docker compose start` or `docker compose up -d`.

`docker compose down` removes the containers and keeps the volume. `down` does not delete databases.

## Reset

This deletes the local volume and every database inside it. It does not touch any hosted database.

```bash
docker compose down -v
docker compose up -d
```

The init script runs again because the data directory is empty. Then run `pnpm db:migrate` again.

## If port 5432 is already taken

Stop the other Postgres, or do not start this stack. This file does not remap the host port; the app and the tests expect `127.0.0.1:5432`.
