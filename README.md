# Textora

*Beyond the words.*

Textora is a planned open-source academic integrity and document intelligence workspace. Its first usable release will compare English PDF, DOCX, TXT, and pasted text against sources the user deliberately authorizes. Reports will show matching passages and what the analysis covered. The local workflow will run on a CPU beside self-hosted services and will require no paid API.

## Repository status

The monorepo contains the web, API, worker, and shared package workspaces, plus the Python analysis project. The [project status](PROJECT_STATUS.md) records current validation and the [roadmap](TASKS.md) tracks service bring-up and product work.

## Run the foundation checks

Use Node.js 24, npm 11, Python 3.13, and uv. These checks run without database or queue services.

```sh
npm ci
npm run check
uv sync --locked --project services/analysis
npm run check:python
```

On Windows PowerShell, use `npm.cmd` if script execution is restricted. The project documentation includes Python interpreter selection, formatting, and linting commands. [Development prerequisites](docs/DEPLOYMENT.md#local-tooling-setup) · [Testing](docs/TESTING.md)

The complete gate also includes live Compose and Chromium checks. [Continuous integration](docs/TESTING.md#continuous-integration)

## Run local infrastructure

Set the PostgreSQL and Redis passwords in a local `.env` based on `.env.example`, then run `docker compose up -d --wait`. The development stack starts PostgreSQL with pgvector and Redis. Run `npm run test:infrastructure` with Docker running to verify startup and data isolation in disposable projects. [Development and test setup](docs/DEPLOYMENT.md#local-infrastructure)

## Run the services

The Express API listens on `127.0.0.1:3000` and the FastAPI analysis service on `127.0.0.1:8000` by default. Both provide `GET /health/live` and `GET /health/ready`. [Startup commands and configuration](docs/DEPLOYMENT.md#run-the-http-services) · [Public API contract](apps/api/openapi.json)

To enable registration and sessions, configure PostgreSQL and apply the account migration. [Account setup](docs/DEPLOYMENT.md#enable-accounts)

## Run the frontend

With the Express API running, start the web workspace with `npm run dev --workspace @textora/web` and open `http://127.0.0.1:5173`. Use the navigation to create an account or sign in. Once signed in, open **Account** to end the current session. [Frontend setup](docs/DEPLOYMENT.md#run-the-frontend) · [Account setup](docs/DEPLOYMENT.md#enable-accounts)

Enable the private analysis service to upload PDF, DOCX, TXT, or pasted text. The **Documents** library supports preview, title search, rename, original-file download, and deletion. [Document setup](docs/DEPLOYMENT.md#enable-document-uploads-and-previews)

## Product scope

- **First usable release (D09).** Private upload and extraction, user-authorized comparison sources, exact and near-exact matching, interactive evidence, report filters, and PDF export.
- **Connected core (E09).** Optional academic and public web discovery, with consent, request budgets, and matches backed by permitted full text.
- **Intelligent analysis and personal workspace (F–J).** Semantic candidates, references, writing feedback, an experimental AI writing assessment subject to evaluation, and document organization and sharing.
- **Institutional features (K).** A separate expansion after production-readiness gates and explicit authorization.

## Project documentation

| Topic | Document |
| --- | --- |
| Engineering and milestone rules | [AGENTS.md](AGENTS.md) |
| Services, data flow, and offsets | [Architecture](docs/ARCHITECTURE.md) |
| Technical choices and license constraints | [Decisions](docs/DECISIONS.md) |
| Provider terms, evidence, and budgets | [Data sources](docs/DATA_SOURCES.md) |
| Privacy and implementation controls | [Security](docs/SECURITY.md) |
| Automated checks and quality gates | [Testing](docs/TESTING.md) |
| Benchmark design and acceptance targets | [Evaluation](docs/EVALUATION.md) |
| Toolchain and single-machine deployment | [Deployment](docs/DEPLOYMENT.md) |

Original Textora code is licensed under Apache-2.0. Dependencies, models, and source material retain their own terms. [License](LICENSE) · [Licensing decision](docs/DECISIONS.md#adr-005--project-and-dependency-licenses)
