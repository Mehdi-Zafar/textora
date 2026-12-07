# Architecture decisions

Reviewed 2026-12-06. Exact package versions and image digests are selected and tested in the milestone that introduces them.

## ADR-001 — Local evidence first

Deliver private uploads, source selection, exact and near-exact alignment, evidence review, and PDF export before external discovery. English is the initial evaluation scope. Version the analyzer and its tokenizer so later language support can introduce distinct segmentation and tests. Establish measured quality through C07 and the full local workflow through D09. [Evaluation](EVALUATION.md)

## ADR-002 — Supported toolchain and single-machine services

Target Node.js 24 LTS with npm 11 and Python 3.13 with a current security-patched interpreter in containers and CI. The installed Node line meets the documented runtime floors for Vite 8 and Prisma ORM 7. Python 3.10 has reached end of life. Verify Python wheel resolution for each dependency on the target platforms when it is introduced. Use npm workspaces and commit npm and Python dependency locks as the workspaces are created. [Node.js releases](https://nodejs.org/en/about/previous-releases) · [Vite 8](https://vite.dev/blog/announcing-vite8.html) · [Prisma requirements](https://docs.prisma.io/docs/orm/reference/system-requirements) · [Python support](https://devguide.python.org/versions/)

A02 pins the TypeScript 6.0 line because the selected typescript-eslint version supports TypeScript versions below 6.1. The shared private config workspace provides strict Node ESM and browser bundler presets, flat ESLint rules, and Prettier settings. The Python service uses a non-packaged uv project and Ruff for development tooling. [typescript-eslint compatibility](https://typescript-eslint.io/users/dependency-versions/) · [uv project configuration](https://docs.astral.sh/uv/concepts/projects/config/)

Use Linux containers on one machine. Start with a patched PostgreSQL 17 image and upstream pgvector support. Use BullMQ with a separate Redis Open Source 8 service under its AGPLv3 option. Keep application and service licenses and notices separate. Configure Redis persistence for queue recovery and disable eviction for the queue instance. Prove migration, connectivity, and queue recovery in the owning milestones. [PostgreSQL support](https://www.postgresql.org/support/versioning/) · [pgvector](https://github.com/pgvector/pgvector) · [BullMQ Redis compatibility](https://docs.bullmq.io/guide/redis-tm-compatibility/) · [Redis licensing](https://redis.io/legal/licenses/)

A03 pins the pgvector 0.8.7 image on PostgreSQL 17 and Redis 8.12.1 by their multi-platform OCI digests. A shared Compose service definition keeps images, health checks, and Redis policy consistent across environments. Development keeps named volumes and operator-set passwords. The standalone test project keeps its own credentials and uses temporary filesystems and dynamic loopback ports. [pgvector images](https://github.com/pgvector/pgvector#docker) · [Official Redis images](https://github.com/docker-library/official-images/blob/master/library/redis)

A04 uses Express 5, Zod, and Pino for the API and FastAPI, Starlette, Uvicorn, and Python's standard logging for analysis. Both processes default to loopback, validate bind settings before startup, and use a shared fixture to verify the request ID and error contract. Uvicorn access logging is disabled in favor of application request logs with controlled fields. [Express error handling](https://expressjs.com/en/guide/error-handling.html) · [FastAPI error handling](https://fastapi.tiangolo.com/tutorial/handling-errors/) · [Uvicorn settings](https://www.uvicorn.org/settings/)

## ADR-003 — Evidence spans and durable reports

Use an immutable extracted-text snapshot per document version and half-open UTF-16 coordinates in cross-service results. Retain Python-native indices within the analyzer and convert from original text at the boundary. Store accepted alignment and provenance separately from changes to report filters. PostgreSQL owns job and result state, while BullMQ coordinates processing. A report carries algorithm and tokenizer versions, coverage, and analysis settings. [Architecture](ARCHITECTURE.md)

## ADR-004 — Optional models and external data

Core matching uses deterministic lexical techniques and a bounded RapidFuzz alignment stage. Evaluate the Apache-2.0 all-MiniLM-L6-v2 model in F01 for English semantic candidates. It produces 384-dimensional vectors and truncates long inputs by default at 256 word pieces. Use bounded windows with pinned model revisions and CPU wheels, and measure memory and latency before adoption. Store semantic embeddings with their model revision and apply owner scoping before ranking. H01 evaluates AI assessment separately. Ship classifications only if an independent evaluation supports them. [MiniLM model card](https://huggingface.co/sentence-transformers/all-MiniLM-L6-v2) · [PyTorch CPU installation](https://pytorch.org/get-started/locally/)

Connected providers are optional, disabled until configured, and subject to per-job consent. Use Crossref for metadata, OpenAlex for metadata discovery, a license-gated arXiv adapter for an initial research corpus, and operator-controlled SearXNG for public web discovery. Keep public discovery, retrieval, and eligibility for passage display distinct. [Data sources](DATA_SOURCES.md)

## ADR-005 — Project and dependency licenses

Original Textora code uses Apache-2.0, a permissive license with an express patent grant. Track transitive notices, bundled assets, deployment images, model weights, and datasets independently before redistribution. [Repository license](../LICENSE) · [Apache License 2.0](https://www.apache.org/licenses/LICENSE-2.0)

| Candidate | Upstream license and decision |
| --- | --- |
| pypdf | BSD-3-Clause. Use for the PDF extraction baseline and test actual text and page boundaries. [pypdf license](https://github.com/py-pdf/pypdf/blob/main/LICENSE) |
| python-docx | MIT. Use with bounded ZIP and XML processing for DOCX. [python-docx license](https://github.com/python-openxml/python-docx/blob/master/LICENSE) |
| RapidFuzz | MIT. Use on bounded candidates for near-exact comparisons. [RapidFuzz license](https://github.com/rapidfuzz/RapidFuzz/blob/main/LICENSE) |
| PyMuPDF | AGPL or commercial terms. Keep out of the Apache-2.0 core dependency set. [PyMuPDF licensing](https://pymupdf.readthedocs.io/en/latest/about.html) |
| Trafilatura | Apache-2.0. Evaluate in E06 for allowed HTML retrieval. [Trafilatura license](https://github.com/adbar/trafilatura/blob/master/LICENSE) |
| PostgreSQL and pgvector | PostgreSQL License. Introduce pgvector infrastructure before vector-backed features. [PostgreSQL license](https://www.postgresql.org/about/licence/) · [pgvector license](https://github.com/pgvector/pgvector/blob/master/LICENSE) |
| Prisma ORM and BullMQ | Apache-2.0 and MIT respectively. Use the self-hosted database and open-source queue libraries. [Prisma license](https://github.com/prisma/prisma/blob/main/LICENSE) · [BullMQ license](https://github.com/taskforcesh/bullmq-typescript/blob/main/LICENSE.md) |
| SearXNG | AGPLv3. Run, if enabled, as an operator-configured standalone service with applicable notices and source obligations. [SearXNG license](https://github.com/searxng/searxng/blob/master/LICENSE) |

## ADR-006 — Frontend routing and tokens

A05 uses React and Vite with React Router for navigation and TanStack Query for API readiness. The browser uses a same-origin API prefix to keep the deployment consistent across local development and reverse proxies. Tailwind consumes shared semantic tokens and locally owned primitives that follow shadcn/ui’s source convention. The current button, card, and badge use native elements and lightweight class composition. [React Router installation](https://reactrouter.com/start/declarative/installation) · [TanStack Query](https://tanstack.com/query/latest/docs/framework/react/quick-start) · [Tailwind source detection](https://tailwindcss.com/docs/detecting-classes-in-source-files) · [shadcn/ui button](https://ui.shadcn.com/docs/components/button)

The [welcome photograph](../apps/web/src/assets/research-desk.jpg) was created with the built-in ImageGen tool and encoded as JPEG for the web. The tool used this prompt.

> Use case: photorealistic-natural. Create a near-square editorial photograph for Textora’s academic workspace. A top-down view of an open off-white book, neatly stacked research pages, and a single indigo pencil on a dark indigo desk. Use understated paper texture, restrained blue-violet accents, and soft directional window light. Fill the crop naturally with the book and papers, using a cohesive premium magazine aesthetic. Paper markings are subtle and indistinct. No readable text, logos, people, or watermarks.

A06 uses native dialog behavior for the mobile drawer and a native select for theme choice. Both navigation surfaces share the available route list. The theme preference stays in browser storage, and focus moves to the main content after navigation. [WAI modal dialog guidance](https://www.w3.org/WAI/ARIA/apg/patterns/dialog-modal/)

## Verification gates

Phase B pins Busboy 1.6.0 (MIT) and its TypeScript declarations for bounded multipart parsing. Extraction uses pypdf 7.2.0 (BSD-3-Clause), Python ZIP parsing, and defusedxml 0.7.1 (PSF) for the DOCX package parts needed at this stage. Express sends bytes only to the configured private analyzer. The initial single-document extraction runs during upload and saves a versioned snapshot. [Busboy](https://github.com/mscdex/busboy) · [pypdf](https://pypi.org/project/pypdf/7.2.0/) · [defusedxml](https://pypi.org/project/defusedxml/0.7.1/)

B03 uses a local filesystem adapter behind a server-side storage interface. The database tracks staged and deleting records across filesystem failures. Attachment responses use a generic filename, and Vite development access is limited to the web workspace, its UI package, and installed dependencies. [Node filesystem API](https://nodejs.org/docs/latest-v24.x/api/fs.html) · [Vite filesystem allowlist](https://vite.dev/config/server-options.html#server-fs-allow)

B02 pins React Hook Form 7.93.0 (MIT) for credential fields, validation, and submission state. TanStack Query keeps the current account in memory, and the server controls sessions through its HttpOnly cookie. The browser suite starts a disposable PostgreSQL instance and deploys the account migrations before starting Express. [React Hook Form](https://react-hook-form.com/docs/useform) · [Playwright](../playwright.config.ts)

B01 uses the Prisma 7 PostgreSQL adapter and deployable migrations. Registration returns 202 for valid submissions and sign-in issues opaque, database-backed sessions separately. A fixed browser origin protects writes, and rate limits apply per socket peer for the single API process. The default local HTTP origin uses a development cookie, and HTTPS uses a Secure host-only cookie. [Prisma PostgreSQL configuration](https://www.prisma.io/docs/orm/v7/overview/databases/postgresql) · [Account contract](../apps/api/openapi.json)

A07 runs the same root quality command locally and in GitHub Actions. Pytest collects both Python test locations, and Playwright builds and checks the app against its own loopback API. CI limits the workflow token to read-only repository access and pins actions to full commit SHAs. [Workflow](../.github/workflows/ci.yml) · [GitHub Actions security guidance](https://docs.github.com/en/actions/reference/security/secure-use)

| Decision or dependency | A01 evidence | Follow-up proof |
| --- | --- | --- |
| Node/npm and Python | Executables confirmed and Unicode passage slicing round-trips between runtimes. | A02 verified locked installs and baseline quality checks on Windows x64. |
| PostgreSQL, pgvector, and Redis | Port 5432 responds. Upstream documentation covers compatibility. | A03 verified both Compose stacks, pgvector queries, Redis configuration, and data isolation on the Docker Linux amd64 engine. |
| Python extraction and optional CPU models | Candidate toolchains and licenses documented. | B06/B07 extraction fixtures and F01 and H01 isolated CPU feasibility and license review. |
| Public provider access | Official policies reviewed for A01. | E02–E09 deterministic contract tests and opt-in live verification. |
