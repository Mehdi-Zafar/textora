# Project status

Updated 2026-12-08.

| Item | Status |
| --- | --- |
| Last completed | B09 — Document library baseline |
| Current | Phase B complete |
| Next | C01 — Source repository data model |
| Working tree baseline | Empty Git repository on unborn `master` before A01 |

## Delivered

Signed-in users can add PDF, DOCX, TXT, or pasted text to a private document library. Textora validates and extracts each upload locally, stores the original and its versioned extraction snapshot, and preserves page spans and UTF-16 mappings for later analysis. The library supports title search, pagination, preview, rename, original-file download, and deletion. Document operations are scoped to the authenticated owner. [Upload setup](docs/DEPLOYMENT.md#enable-document-uploads-and-previews) · [API contract](apps/api/openapi.json)

## Decisions and limits

- Use Node.js 24 LTS, npm 11, Python 3.13, PostgreSQL 17 with pgvector, and Redis Open Source 8 with BullMQ on a single machine. A02 uses TypeScript 6.0 in the supported typescript-eslint range and Ruff for Python linting and formatting. [Decisions](docs/DECISIONS.md)
- Prioritize private local English similarity through D09. Then add opt-in discovery with real source evidence and a free-usage budget. Evaluate optional semantic and AI assessment models only in their own milestones. See [providers](docs/DATA_SOURCES.md) and [evaluation](docs/EVALUATION.md).
- Node 24.16.0, npm 11.13.0, and Python 3.13.5 were used for validation. A03 verified Linux amd64 Docker 29.9.3 with Compose v5.7.0. The development PostgreSQL port defaults to 5433 because the host already has a listener on 5432. [Deployment](docs/DEPLOYMENT.md)
- Both service images use digest pins. Local development uses configured credentials. Disposable test services use their own credentials and state. [Decisions](docs/DECISIONS.md)
- Both HTTP services default to loopback. When an account database is configured, Express readiness also checks its account tables. Account write requests require the configured browser origin. The API issues host-only Secure cookies for HTTPS and stores only session-token digests. [Architecture](docs/ARCHITECTURE.md#accounts-and-sessions) · [Security](docs/SECURITY.md)
- The frontend uses a same-origin API prefix. The development and preview servers proxy it to Express. The shell defaults to the system theme and stores Light or Dark overrides in the browser. Navigation shows the currently available routes. [Architecture](docs/ARCHITECTURE.md#frontend-foundation)
- Registration provides a neutral acknowledgement and a link to sign in separately. The browser keeps account details in memory and the HttpOnly cookie carries the session. Local account flows require a migrated PostgreSQL database and a matching `WEB_ORIGIN`. [Account setup](docs/DEPLOYMENT.md#enable-accounts)
- The local storage adapter uses generated UUID keys, a private directory, and a 10 MiB per-version limit. A process interruption before publication can leave a hidden staging record for operator cleanup. Automated reconciliation remains deferred. [Document storage](docs/ARCHITECTURE.md#document-storage)
- Uploads require the private analysis service and its shared token. Extraction runs during upload, one document at a time. PDFs with encryption or no readable text show a preview status and remain downloadable. OCR is deferred. Existing versions without extraction snapshots remain downloadable. Windows uses application size limits and a wall timeout. Linux also applies process CPU and memory limits. [Extraction design](docs/ARCHITECTURE.md#upload-and-extraction) · [Upload setup](docs/DEPLOYMENT.md#enable-document-uploads-and-previews)
- GitHub Actions runs on Ubuntu 24.04 with pinned action commits and a read-only repository token. The first hosted run is tracked in GitHub Actions. [Workflow](.github/workflows/ci.yml)

## Validation

- `npm run check` passed lint, formatting, type checking, and 32 JavaScript tests on Windows (2 workspace, 9 API, and 21 frontend).
- `npm run check:ci` passed the fast checks, API and web builds, Ruff checks, 17 Python tests, 15 infrastructure test entries, and 8 Chromium tests. The integration run applied all three migrations and found none pending on the second deployment. The Windows run disabled the local pytest cache.
- Chromium used disposable PostgreSQL, private file storage, and the real local analyzer to verify all four input types, invalid-format feedback, desktop and 320 px mobile workflows, cross-account denial, rename, search, download, and deletion.

Run the documented [foundation checks](docs/TESTING.md#foundation-checks) from the repository root.

## C01 handoff

Model private comparison sources and passages with ownership, hashes, and provenance. [Roadmap](TASKS.md#phase-c--local-similarity-analysis)
