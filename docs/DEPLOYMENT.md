# Deployment and development prerequisites

## A01 environment check

| Item | Observed on 2026-12-06 |
| --- | --- |
| Repository | Empty Git repository on unborn `master` with no tracked files or configured remotes at the start. |
| Host and shell | Windows x64 and Windows PowerShell 5.1. Node.js reports eight available logical processors and about 15.6 GiB total memory. The workspace volume had about 125 GiB free. |
| Git | 2.49.0.windows.1. Global ignore file inaccessible in the sandbox. Repo inspection still returned the worktree state. |
| Node.js and npm | Node 24.16.0, npm 11.13.0 via `npm.cmd`. The PowerShell execution policy is Restricted. |
| Python | PATH selects 3.10.11. Python 3.13.5 with pip 25.1.1 runs through its explicit executable under `AppData/Local/Programs/Python/Python313`. The Python launcher could not enumerate installations in this session. |
| Docker and Compose | CLI 29.9.3 and Compose v5.7.0. Docker configuration was inaccessible, the daemon endpoint was absent, and the WSL status probe returned access denied. |
| PostgreSQL | `psql` 17.4 client. `pg_isready` reports that `127.0.0.1:5432` accepts connections. Credentials, server version, and pgvector availability remain unverified. |
| Redis | No `redis-server` executable on PATH. The localhost default Redis port refused connections. |
| Package registries | Read-only HTTPS probes to npm and PyPI could not connect from the shell. No packages or images were installed. |

## Local tooling setup

Use a current patch of Node.js 24 with npm 11, and Python 3.13 with uv (verified with uv 0.13.13). The version files select the supported runtime lines. Install the tool dependencies from the repository root using the supplied lockfiles. [npm clean install](https://docs.npmjs.com/cli/v11/commands/npm-ci/) · [uv project locking and syncing](https://docs.astral.sh/uv/concepts/projects/sync/)

```sh
npm ci
uv sync --locked --project services/analysis
```

Use `npm.cmd` in PowerShell when execution policy prevents loading the npm PowerShell shim. If uv finds an older Python first, pass the path of the 3.13 executable with `--python` to `uv sync` and `uv run`. On the inspected host it is available at `$env:LOCALAPPDATA/Programs/Python/Python313/python.exe`.

## Local infrastructure

Use Docker Engine in Linux container mode with Docker Compose. For first-time setup, copy [.env.example](../.env.example) to `.env` and set distinct values for `POSTGRES_PASSWORD` and `REDIS_PASSWORD`. The sample leaves both blank. You can generate each with `node -p "require('node:crypto').randomBytes(24).toString('hex')"`. Connected discovery defaults to off.

```sh
docker compose up -d --wait
docker compose ps
docker compose down
```

Development publishes PostgreSQL at `127.0.0.1:5433` and Redis at `127.0.0.1:6379`. Set `POSTGRES_PORT` and `REDIS_PORT` in `.env` if either port is occupied. Populate `DATABASE_URL` and `REDIS_URL` for host-based application processes when they are introduced. Use `postgresql://textora:<password>@127.0.0.1:5433/textora` and `redis://:<password>@127.0.0.1:6379/0` with your actual settings and URL-encoded credentials.

PostgreSQL enables pgvector when initializing a new volume. Its health check connects over TCP with the configured credentials and verifies the vector type. Redis requires authentication and uses append-only persistence and the `noeviction` policy. The development database and Redis data live in separate named volumes. `docker compose down` retains those volumes. [PostgreSQL image initialization](https://hub.docker.com/_/postgres) · [Redis persistence](https://redis.io/docs/latest/operate/oss_and_stack/management/persistence/)

### Isolated test services

`npm run test:infrastructure` starts a disposable development-check stack alongside a separate test stack, verifies the services, and removes the temporary projects afterward. Automated tests generate fresh credentials. To start a manual test stack, set `TEXTORA_TEST_POSTGRES_PASSWORD` and `TEXTORA_TEST_REDIS_PASSWORD` to distinct randomly generated values in the shell, then run the following from the repository root.

```sh
docker compose -f infrastructure/compose.test.yml up -d --wait
docker compose -f infrastructure/compose.test.yml port postgres 5432
docker compose -f infrastructure/compose.test.yml port redis 6379
```

Use the displayed loopback ports, the database and PostgreSQL username `textora_test`, and the passwords you set in the shell. The database and Redis files live in memory for the lifetime of their containers. In the same shell, stop the manual stack with `docker compose -f infrastructure/compose.test.yml down`.

## Run the HTTP services

After installing dependencies from both lockfiles, build and start the API from the repository root.

```sh
npm run build
npm run start --workspace @textora/api
```

Start the analysis service from a second terminal.

```sh
cd services/analysis
uv run --locked python -m textora_analysis
```

The API reads the repository `.env` when present. The analysis process uses the shell environment. To load the root file for analysis, add `--env-file ../../.env` to the uv command before `python`. Shell settings take precedence.

| Setting | Default | Accepted values |
| --- | --- | --- |
| `API_HOST`, `ANALYSIS_HOST` | `127.0.0.1` | IPv4 or IPv6 bind address |
| `API_PORT` | `3000` | Whole number from 1 through 65535 |
| `ANALYSIS_PORT` | `8000` | Whole number from 1 through 65535 |
| `TEXTORA_LOG_LEVEL` | `info` | `debug`, `info`, `warn`, or `error` |
| `TEXTORA_STORAGE_DIR` | unset | Dedicated private directory outside the repository or within its `data/` directory. Relative paths resolve from the repository root. |
| `ANALYSIS_SERVICE_URL` | `http://127.0.0.1:8000` | Exact internal HTTPS origin or loopback HTTP origin used by the API. |
| `TEXTORA_ANALYSIS_TOKEN` | unset | Shared 32–256 character base64url-style secret required for upload extraction. |

Use `GET /health/live` for liveness and `GET /health/ready` for readiness. Healthy responses are `{"status":"ok"}` and `{"status":"ready"}`. With PostgreSQL configured, Express checks that the account and document tables can be read. Keep the analysis HTTP service private. [API contract](../apps/api/openapi.json)

### Enable accounts

Start the local Compose services and set `DATABASE_URL` in the repository `.env` to the development PostgreSQL URL. Set `WEB_ORIGIN` to the exact origin serving the browser, including any non-default port. The default is `http://127.0.0.1:5173`. Non-loopback origins require HTTPS.

```sh
npm run db:migrate --workspace @textora/api
npm run build --workspace @textora/api
npm run start --workspace @textora/api
```

Account routes return 503 until `DATABASE_URL` is configured. A configured database must have the migrations applied before the API reports readiness. In the browser, open **Create an account** in the navigation, submit the form, and continue to **Sign in**. Open **Account** to see the email address or sign out. [API contract](../apps/api/openapi.json)

### Enable private document storage

Set `TEXTORA_STORAGE_DIR` in `.env`, for example `./data/documents`, and deploy the latest API migrations using the command above. The API creates missing directories. On POSIX, an existing storage root must grant access only to the API service owner. On Windows, set the folder ACL so only the API service account and trusted operators can access it. Use a dedicated directory with trusted parents and keep it outside any static server root. Use an ordinary local directory or a private mounted volume. [API contract](../apps/api/openapi.json)

With storage configured, readiness checks that the directory is usable. After a process interruption, owners can retry an outstanding document deletion through the API. An interruption before publication can leave a hidden staging record for operator cleanup. Automated reconciliation and backup procedures are deferred. [Architecture](ARCHITECTURE.md#document-storage)

### Enable document uploads and previews

Generate a shared secret with `node -e "console.log(require('node:crypto').randomBytes(32).toString('base64url'))"` and place it in the repository `.env` as `TEXTORA_ANALYSIS_TOKEN`. Start the API and the analysis service with that same local configuration. Start the analysis service from `services/analysis` with `uv run --locked --env-file ../../.env python -m textora_analysis`. Keep its port private. Use the **Documents** navigation link after signing in. [API contract](../apps/api/openapi.json)

The local extractor handles one upload at a time. File bytes are capped at 10 MiB, extracted and normalized text at two million UTF-16 units each, and a document at 50,000 words and 100 PDF pages. DOCX package metadata is bounded to 1,024 entries and 32 MiB of declared expanded data, with an 8 MiB limit on each XML part read. Malformed files fail validation. Encrypted or text-free PDFs remain downloadable and show their preview status. OCR is a later feature. The parser subprocess has a 12-second wall timeout and Linux address-space and CPU limits. On Windows, use the same application bounds and wall timeout. [Security design](SECURITY.md)

## Run the frontend

Start the Express API first, then run `npm run dev --workspace @textora/web` from the repository root. Vite serves the interface at `http://127.0.0.1:5173` by default. Set `WEB_PORT` in the repository `.env` to change the development port.

The default browser API prefix is `/api`. Set `VITE_API_BASE_URL` to a same-origin path reserved for API requests to customize it at build time. The Vite development and preview servers forward that prefix to `API_HOST` and `API_PORT` and strip it before forwarding. For a standalone build, give the web server the same proxy rule and serve the frontend’s `index.html` for client-side routes. Keep secrets in server-only environment variables. [Vite environment variables](https://vite.dev/guide/env-and-mode.html) · [Vite proxy options](https://vite.dev/config/server-options.html#server-proxy)

Build the frontend with `npm run build --workspace @textora/web`. For a local check of that bundle, run `npm run preview --workspace @textora/web`. Use the same API prefix for the build and preview.

## Bring-up plan

- **J06–J07.** Document supported production Docker builds, a TLS reverse proxy, secret provisioning, storage paths, dependency updates, retention, and tested database and file backups and restore. Bind databases, Redis, and analysis to private networks.

Linux Docker Engine with the Compose plugin is the primary deployment path. Docker Desktop is optional and has usage-specific subscription terms, including free personal and education usage. [Docker Desktop licensing](https://docs.docker.com/subscription-billing/desktop-license/)

## Initial resource assumptions

Use 4 vCPU and 8 GiB RAM as a provisional single-machine evaluation profile. Start with one analysis job at a time, a 10 MiB upload limit, a 100-page PDF limit, and 50,000 words or two million extracted characters per document, whichever cap is hit first. Document these settings as defaults to validate and tune at the owning milestones. Optional models should use separate setup and resource budgets. Record actual CPU, memory, timing, and corpus size before publishing minimum hardware guidance. [Evaluation](EVALUATION.md)
