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

J04 sets WCAG 2.2 AA as the target for the critical workflows and keeps axe 4.14.1 as the rule engine. Checks that axe does not make, such as covered focus, field borders, and text spacing, run in the same browser suite without another dependency. Shared buttons keep native `disabled` behavior and return focus after work finishes, so forms and tests keep their meaning. [Accessibility review](ACCESSIBILITY.md#j04-accessibility-review)

J03 moves the route wiring to one module that the server and the security suite share. The suite takes its operations from the API contract, so coverage follows the documented surface. The content policy is written into the built page and leaves development unchanged, since Vite needs inline scripts there. Zod runs without generated code to comply with it. npm overrides pin `effect` 3.22.6 (MIT) and `mysql2` 3.27.0 (MIT), because Prisma 7.10.1 pins affected releases and version 8 is a major upgrade. Remove the overrides when Prisma updates them. `npm ls` reports both as invalid, while `npm ci` accepts them. [Security review](SECURITY.md#j03-security-review)

J02 enforces account limits in PostgreSQL under the account row lock that already fences uploads against account deletion. Cleanup runs in the single analysis worker, so the deployment needs no scheduler. Three defaults favor keeping data: retention is off until the operator sets it, files without a record are only reported, and a dry run is available for every task. Guest use stays out because Textora has no guest mode, and every private object belongs to an account. J02 also adds source deletion, since a limit on sources needs a way to free space. No dependencies were added. [Account limits](ARCHITECTURE.md#account-limits) · [Cleanup and retention](ARCHITECTURE.md#cleanup-and-retention)

## ADR-003 — Evidence spans and durable reports

Use an immutable extracted-text snapshot per document version and half-open UTF-16 coordinates in cross-service results. Retain Python-native indices within the analyzer and convert from original text at the boundary. Store accepted alignment and provenance separately from changes to report filters. PostgreSQL owns job and result state, while BullMQ coordinates processing. A report carries algorithm and tokenizer versions, coverage, and analysis settings. [Architecture](ARCHITECTURE.md)

I02 enforces owner equality on label assignments with composite foreign keys. I03 applies an aggregate request cap and retains independent upload publication. I04 commits admission and batch outcomes in PostgreSQL using a client-generated idempotency key, then uses the existing Redis delivery path. I05 starts a new job through the same admission check after reviewing the earlier settings. [Workspace architecture](ARCHITECTURE.md#document-organization-and-batch-operations)

I06 assigns each appended version its number at publication under the document lock. A durable reservation tracks the blob before publication. Comparison uses bounded line alignment and presents the saved score alongside each report's settings and source coverage. [Versioning architecture](ARCHITECTURE.md#document-versioning-and-comparison)

I07 uses the saved evidence and filtered report projection for every attachment. I08 stores grants with a digest, expiry, and a fixed aggregate-only report summary. I09 uses offline recovery codes and a local inbox so a standalone installation can support account recovery and notifications without mail delivery. Account export streams JSON using the existing libraries. I06–I09 add no runtime dependencies. [Report sharing](ARCHITECTURE.md#report-exports-and-private-links) · [Account controls](ARCHITECTURE.md#account-settings-and-data-control)

## ADR-004 — Optional models and external data

F01 selects the publisher's float32 ONNX export of Apache-2.0 all-MiniLM-L6-v2 for English semantic candidate retrieval. It supplies 384-dimensional unit vectors from attention-mask mean pooling. Use windows of at most 256 tokens including special tokens. The comparable float32 BGE model consumed more memory and had higher latency on the F01 host. MiniLM's AVX2-targeted dynamic int8 export was faster, but the same passage's vector shifted when an unrelated passage shared its batch. Keep the float32 artifact and tokenizer revisions pinned and include the embedding profile with stored vectors when F02 adds indexing. Use lexical evidence exclusively for verified scores. H01 evaluates AI assessment separately. [MiniLM model card](https://huggingface.co/sentence-transformers/all-MiniLM-L6-v2) · [BGE model card](https://huggingface.co/BAAI/bge-small-en-v1.5) · [F01 evaluation](EVALUATION.md#f01-cpu-embedding-feasibility)

H01 selects the pinned Tamarillo Tiny INT8 classifier for the H02 research harness and records the Fakespot RoBERTa-base INT8 export as a comparison baseline. The H01 benchmark reuses the locked ONNX Runtime, NumPy, and Tokenizers group. The experimental candidate uses local, verified artifacts. H04 governs release through an independent holdout and explicit abstention. [CPU feasibility](EVALUATION.md#h01-cpu-model-feasibility) · [H04 protocol](EVALUATION.md#locked-h04-evaluation-protocol)

H02 and H03 use the same verified CPU model and windowing code in the internal analyzer and evaluation harness. H05 reads a checked-in release policy before dispatching any report assessment. The current H04 receipt withholds release because the required independent cohorts are unavailable. [Assessment architecture](ARCHITECTURE.md#experimental-ai-writing-assessment) · [H04 status](EVALUATION.md#h04-evaluation-status)

The optional `embeddings` dependency group pins ONNX Runtime 1.23.2 (MIT), NumPy 2.3.5 (BSD-3-Clause), and Hugging Face Tokenizers 0.22.2 (Apache-2.0). Setup downloads the original publisher artifacts separately. Inference verifies file lengths and digests and loads ONNX and tokenizer data locally on the CPU. The model licenses and weight provenance are recorded separately from the dependency licenses. [Artifact manifest](../services/analysis/textora_analysis/embedding_models.json) · [ONNX Runtime package](https://pypi.org/project/onnxruntime/1.23.2/) · [Tokenizers package](https://pypi.org/project/tokenizers/0.22.2/)

F02–F05 use the existing pgvector extension for bounded exact cosine search after owner and source selection. The optional evaluation uses a separately pinned PyArrow 22.0.0 reader for the PAWS-Wiki test parquet. The held-out result controls the shipped review capability, and its precision shortfall keeps that capability disabled. [F05 evaluation](EVALUATION.md#f05-held-out-semantic-evaluation)

G01 uses bounded, local pattern matching for common IEEE and APA citations. The structured profile is versioned separately inside each immutable extraction snapshot and adds no dependencies. Reports expose original offsets through an authorized paginated read. The parser relies on explicit reference headings and line structure. Layout loss, unconventional formatting, and ambiguous author or date text can reduce coverage. [Structured citation extraction](ARCHITECTURE.md#structured-citation-extraction)

G02 computes citation links locally at report read time from the saved keys and original offsets. Numbered intervals use sorted observed reference numbers, so the evaluator can count and surface gaps without expanding large spans. Author–year linking preserves exact year suffixes and reports ambiguity with up to 16 candidate references when a key matches multiple entries. [Citation linking](ARCHITECTURE.md#citation-linking)

G03 reuses the Crossref adapter for consented DOI verification and compares bibliographic fields locally. The first metadata observation is retained in a separate report-owned row for reproducible review. Provider failures and missing records stay retryable, and the report deletion cascade removes saved observations. No additional dependency is required. [Reference verification](ARCHITECTURE.md#reference-verification)

G04 and G07 use one original-text reader for citation, writing, and similarity navigation. G05 and G06 persist versioned writing results with the extraction snapshot and use a pinned `pyspellchecker==0.8.4` dependency for the bundled English dictionary and one-edit suggestions. The spelling and grammar checks run inside the existing CPU-bounded, network-denied extraction worker. The Python lock records the dependency and artifact hashes. [Citation review](ARCHITECTURE.md#citation-review) · [Writing analysis](ARCHITECTURE.md#writing-analysis)

Connected providers are optional, disabled until configured, and subject to per-job consent. Use Crossref for metadata, OpenAlex for metadata discovery, a license-gated arXiv adapter for an initial research corpus, and operator-controlled SearXNG for public web discovery. Keep public discovery, retrieval, and eligibility for passage display distinct. [Data sources](DATA_SOURCES.md)

E01–E02 use Node's fetch and existing Zod validation for the internal provider runtime and Crossref DOI lookup. Crossref uses the fixed free REST endpoint, a process-local cooldown, and bounded responses. The result records normalized metadata and a fingerprint of the observed provider response. [Discovery provider contract](ARCHITECTURE.md#discovery-provider-contract) · [Crossref access and limits](https://www.crossref.org/documentation/retrieve-metadata/rest-api/access-and-authentication/)

E03 charges OpenAlex's first-page keyword search against a shared PostgreSQL ledger and reconciles the reservation with provider metering. It checks the provider's free-tier pricing and reported remaining allowance before transmitting the user-approved phrase. [OpenAlex search profile](DATA_SOURCES.md#openalex-search-profile)

E04 chooses Europe PMC for open-access catalog search and article-level license signals. E06–E09 use the existing Python XML parser and worker limits with the official PMC EFetch route for hosted articles. The allowed request contains the public PMCID and fixed parameters. It verifies CC BY or CC0 against the article before storing or comparing body prose. E07 uses a 24-hour cache and E08 persists only bounded excerpts in owner-scoped reports. No new direct dependencies are needed. [Europe PMC article profile](DATA_SOURCES.md#europe-pmc-article-profile)

E05 uses the SearXNG JSON search API on an operator-managed instance. It sends the approved phrase as a form and records observed upstream coverage using the existing discovery pacing ledger. The adapter contributes metadata coverage. [SearXNG search profile](DATA_SOURCES.md#searxng-search-profile)

## ADR-005 — Project and dependency licenses

Original Textora code uses Apache-2.0, a permissive license with an express patent grant. Track transitive notices, bundled assets, deployment images, model weights, and datasets independently before redistribution. [Repository license](../LICENSE) · [Apache License 2.0](https://www.apache.org/licenses/LICENSE-2.0)

| Candidate | Upstream license and decision |
| --- | --- |
| pypdf | BSD-3-Clause. Use for the PDF extraction baseline and test actual text and page boundaries. [pypdf license](https://github.com/py-pdf/pypdf/blob/main/LICENSE) |
| python-docx | MIT. Use with bounded ZIP and XML processing for DOCX. [python-docx license](https://github.com/python-openxml/python-docx/blob/master/LICENSE) |
| RapidFuzz | MIT. Use on bounded candidates for near-exact comparisons. [RapidFuzz license](https://github.com/rapidfuzz/RapidFuzz/blob/main/LICENSE) |
| PyMuPDF | AGPL or commercial terms. Keep out of the Apache-2.0 core dependency set. [PyMuPDF licensing](https://pymupdf.readthedocs.io/en/latest/about.html) |
| Trafilatura | Apache-2.0. Consider if an approved HTML source warrants a separate parser. E06 accepts licensed JATS XML. [Trafilatura license](https://github.com/adbar/trafilatura/blob/master/LICENSE) |
| PostgreSQL and pgvector | PostgreSQL License. Introduce pgvector infrastructure before vector-backed features. [PostgreSQL license](https://www.postgresql.org/about/licence/) · [pgvector license](https://github.com/pgvector/pgvector/blob/master/LICENSE) |
| Prisma ORM and BullMQ | Apache-2.0 and MIT respectively. Use the self-hosted database and open-source queue libraries. [Prisma license](https://github.com/prisma/prisma/blob/main/LICENSE) · [BullMQ license](https://github.com/taskforcesh/bullmq-typescript/blob/main/LICENSE.md) |
| SearXNG | AGPLv3. Run, if enabled, as an operator-configured standalone service with applicable notices and source obligations. [SearXNG license](https://github.com/searxng/searxng/blob/master/LICENSE) |

## ADR-006 — Frontend routing and tokens

A05 uses React and Vite with React Router for navigation and TanStack Query for API readiness. The browser uses a same-origin API prefix to keep the deployment consistent across local development and reverse proxies. Tailwind consumes shared semantic tokens and locally owned primitives that follow shadcn/ui’s source convention. The current button, card, and badge use native elements and lightweight class composition. [React Router installation](https://reactrouter.com/start/declarative/installation) · [TanStack Query](https://tanstack.com/query/latest/docs/framework/react/quick-start) · [Tailwind source detection](https://tailwindcss.com/docs/detecting-classes-in-source-files) · [shadcn/ui button](https://ui.shadcn.com/docs/components/button)

The [welcome photograph](../apps/web/src/assets/research-desk.jpg) was created with the built-in ImageGen tool and encoded as JPEG for the web. The tool used this prompt.

> Use case: photorealistic-natural. Create a near-square editorial photograph for Textora’s academic workspace. A top-down view of an open off-white book, neatly stacked research pages, and a single indigo pencil on a dark indigo desk. Use understated paper texture, restrained blue-violet accents, and soft directional window light. Fill the crop naturally with the book and papers, using a cohesive premium magazine aesthetic. Paper markings are subtle and indistinct. No readable text, logos, people, or watermarks.

A06 uses native dialog behavior for the mobile drawer and a native select for theme choice. Both navigation surfaces share the available route list. The theme preference stays in browser storage, and focus moves to the main content after navigation. [WAI modal dialog guidance](https://www.w3.org/WAI/ARIA/apg/patterns/dialog-modal/)

## Verification gates

J01 uses an operator-granted database role for a read-only deployment health view. The dashboard uses PostgreSQL job counts, one worker heartbeat, and one passive observation per provider. The administrator permission leaves document and report authorization owner-scoped. The milestone adds no dependencies. [Administration architecture](ARCHITECTURE.md#administration-health)

C03 uses an in-memory five-word index over the explicitly selected source. Each key contains the normalized words in order, and Python resolves hash collisions with tuple equality. This baseline performs a single local comparison and returns original UTF-16 offsets with bounded source evidence. [Exact matching architecture](ARCHITECTURE.md#exact-matching)

C04 advances the matching profile to `exact-alignment-v2`. The response uses `minimumWordsPerMatch` for the five-word seed threshold and `wordCount` for each extended passage. The result cap applies to maximal alignments, and occurrences at different positions retain their own evidence. [API contract](../apps/api/openapi.json)

C05 uses shared bigrams and Jaccard ranking with a bounded edit-distance traceback in Python's standard library. The separate `near-exact-alignment-v1` endpoint shares the exact comparison authorization, worker isolation, and resource limits. It exposes the two passage ranges and their alignment operations for the later scoring milestone. [Near-exact matching architecture](ARCHITECTURE.md#near-exact-matching)

C06 uses the matcher’s original word layout and interval union with exact precedence. Near-exact credit covers paired equal or substituted words. The saved evidence retains alignment gaps and underlying matches for filter restoration. [Text and score contracts](ARCHITECTURE.md#text-and-score-contracts)

C08–C10 pin BullMQ 6.7.14 and its ioredis 5.11.1 driver in the worker workspace. PostgreSQL is the durable source of job settings, state and reports. The worker reconciles queued rows to Redis and uses generation-fenced leases to coordinate duplicate delivery, retries and cancellation. The migration adds job and report tables with document-version cascades. [BullMQ connections](https://docs.bullmq.io/guide/connections) · [BullMQ job IDs](https://docs.bullmq.io/guide/jobs/job-ids) · [Local analysis jobs and reports](ARCHITECTURE.md#local-analysis-jobs-and-reports)

D01–D03 use direct references to owned document versions alongside indexed private sources. Analysis records and reports that depend on a reference version follow its document deletion lifecycle. The browser polls the job resource while work is active and reads a separate saved overview containing scores, settings and coverage. [Local analysis jobs and reports](ARCHITECTURE.md#local-analysis-jobs-and-reports)

D08 pins PDFKit 0.21.0 and Fontkit 3.1.1 under MIT, with `@types/pdfkit` 0.17.7 and `@types/fontkit` 2.0.9 for the API workspace. The renderer embeds regular and bold Noto Sans from `@expo-google-fonts/noto-sans` 0.4.2. Font files use OFL 1.1 and the package code uses MIT. Unsupported characters are written as Unicode code points. PDF generation runs in the API using saved evidence and a bounded output buffer. [PDFKit embedding](https://pdfkit.org/docs/text.html) · [Fontkit](https://github.com/foliojs/fontkit) · [Noto Sans font package](https://www.npmjs.com/package/@expo-google-fonts/noto-sans)

D09 pins `@axe-core/playwright` 4.14.1 (MPL 2.0) as a development dependency for browser accessibility checks. Playwright runs WCAG 2.1 A and AA tagged rules on the core workflow alongside keyboard and focus assertions. [Playwright accessibility testing](https://playwright.dev/docs/accessibility-testing)

C02 uses a PostgreSQL GIN array index for local paragraph-level lexical candidates. Index availability is versioned by tokenizer profile. Original text and UTF-16 offsets remain stable across rebuilds. The source import API stores extracted text and file digests. [Source repository architecture](ARCHITECTURE.md#private-source-repository)

C01 deduplicates private sources by owner, exact extracted text digest, and extraction and segmentation profiles. Separate provenance records preserve different original files and license declarations for the same text. Passages reference the original text by UTF-16 range, so each source stores that text once. [Private source repository](ARCHITECTURE.md#private-source-repository) · [Prisma compound constraints](https://docs.prisma.io/docs/orm/prisma-client/special-fields-and-types/working-with-composite-ids-and-constraints)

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
