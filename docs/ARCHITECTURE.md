# Architecture

Textora starts as one self-hosted deployment with a browser UI, an API, a queue worker, and an internal analysis service. Build the private local workflow through D09. Connected discovery, semantic search, and optional models build on the same report and authorization boundaries. See [decisions](DECISIONS.md) for the rationale and [deployment](DEPLOYMENT.md) for the toolchain.

## Components

```mermaid
flowchart LR
    Browser --> Web["React UI and same-origin API"]
    Web --> API["Express API"]
    API --> DB[("PostgreSQL + pgvector")]
    API --> Files[("Private file volume")]
    API --> Queue[("Redis / BullMQ")]
    Queue --> Worker["Node worker"]
    Worker --> DB
    Worker --> Files
    Worker --> Engine["Internal FastAPI analysis"]
    Worker -. "Optional connected discovery" .-> Providers["Provider APIs and permitted sources"]
```

| Location | Responsibility |
| --- | --- |
| `apps/web` | React, TypeScript, Vite, Tailwind CSS, shadcn/ui, React Router, TanStack Query and Table, React Hook Form, Zod, Lucide, Recharts, and PDF.js when needed. Use Zustand only for justified global state. |
| `apps/api` | Versioned REST and OpenAPI contracts, sessions, authorization, private storage access, job submission, report retrieval, and downloads. |
| `apps/worker` | BullMQ dispatch, stage coordination, idempotent retries, cancellation, integration budgets, and worker health. |
| `services/analysis` | Internal FastAPI operations for extraction, normalization, alignment, ranking, and optional CPU inference. Receives bounded bytes or text and returns structured results. |
| `packages/` | Shared UI, TypeScript types, Zod validation, and tooling configuration. Verify Node–Python contracts with small versioned fixtures. |
| `tests/`, `infrastructure/`, `scripts/` | Cross-service tests and fixtures, deployment support, and reproducible maintenance and evaluation commands. |

PostgreSQL owns user and session records, document versions, source access, job state, and reports. Redis transports jobs and supports bounded transient state. The local Compose stack enables pgvector when PostgreSQL initializes a new data directory. Prisma handles ordinary relational data and application schema migrations. Phase F adds vector storage and uses parameterized SQL for vector operations. [Local infrastructure](DEPLOYMENT.md#local-infrastructure) · [Prisma ORM 7 extension guidance](https://www.prisma.io/docs/orm/v7/prisma-schema/postgresql-extensions)

## HTTP service foundation

The API publishes its [OpenAPI contract](../apps/api/openapi.json). FastAPI generates its internal contract at `GET /openapi.json`. Both processes validate configuration before serving requests. Health responses carry a server-generated `X-Request-ID` header. HTTP errors use the same JSON envelope with `error.code`, `error.message`, and `error.requestId`. The body and header IDs match. Unknown paths and unsupported methods return 404 and 405, respectively.

Both services log structured JSON with a service name, severity, timestamp, and request ID for request events. Request completion events include the HTTP status and elapsed milliseconds. Unexpected failures use a stable error code and a generic response. API readiness also checks the account tables when a database is configured. [Service startup](DEPLOYMENT.md#run-the-http-services)

## Accounts and sessions

Prisma manages the PostgreSQL user and session tables. Registration accepts valid submissions with the same response for new and existing email addresses. Sign-in verifies Argon2id credentials and issues a new session. The server stores only a SHA-256 digest of the random token and checks expiry on every protected request. Sign-in rotates a presented session. Logout deletes the current session and logout-all deletes sessions scoped to the authenticated account. [Account API](../apps/api/openapi.json) · [Security](SECURITY.md)

## Frontend foundation

The Vite entry point mounts React, React Router, and the TanStack Query provider. The routes cover the welcome page, live API status, registration, sign-in, and the protected account page. The browser client validates readiness and account responses, bounds requests, and sends them to the configured same-origin prefix. The status page shows loading, success, and failure and lets the user recheck.

The browser checks the HttpOnly session through `/v1/auth/me`. TanStack Query holds the account in memory and rechecks active sessions on window focus, reconnect, and once per minute while the app is visible. Successful sign-in and logout update the shared session state for both desktop and mobile navigation. A 401 clears the account and sends a visitor on the account page to sign in. An unavailable session check offers a retry. React Hook Form manages the credential fields and their validation feedback.

The shared UI workspace provides buttons, cards, and badges. Tailwind builds their styles against semantic light and dark tokens. The shell shares one navigation definition between a collapsible desktop sidebar and a native modal drawer below 52rem. It focuses the main landmark after route changes. A reusable content layout provides page headings and descriptions. [Frontend setup](DEPLOYMENT.md#run-the-frontend)

The header theme selector defaults to System and follows changes to the operating system’s preference. Explicit Light or Dark settings override it. The browser stores the selection locally, and the resolved theme applies across routes through the document’s `data-theme` attribute.

## Analysis workflow

1. Authorize and validate the upload or pasted text, then save a private immutable version. Treat file payloads and extracted strings as untrusted.
2. Select explicitly authorized reference versions or private repository sources. Persist the analysis configuration and job before dispatch. Send an opaque job ID to Redis. Poll the API for real stage transitions.
3. The worker verifies current access, claims the job, and calls internal analysis operations. Extract page boundaries where supported, index comparable passages, find lexical candidates, extend exact matches, and align bounded near-exact candidates. A connected job may also compare retrieved text that passes access and license checks.
4. Persist versioned source evidence, provenance, token counts, coverage, outcomes, and settings. Publish a report and its terminal state together in PostgreSQL. An authorized report read applies filters to the saved findings. Exports use the same settings and score calculation.

Use a deterministic queue ID per dispatch and reconcile enqueue failures from persisted job state. Protect state transitions and final report publication against duplicate worker delivery and cancellation. Check access at job creation, when resolving input data, and on report/export access. Bound or cancel individual stages and save partial results with the actual coverage when appropriate.

## Text and score contracts

The immutable extracted text is the display and evidence coordinate space. Each normalized token maps to one or more original text ranges. Preserve page bounds, headings, quotations, citations, and bibliography ranges where extraction supports them. Persist half-open UTF-16 offsets as `[start, end)` for submitted and source text, so the browser can slice the same spans the service matched. Convert Python indices at the serialization boundary and test supplementary characters, combining sequences, normalization expansion, and line endings. [Python Unicode normalization](https://docs.python.org/3/library/unicodedata.html) · [JavaScript string length](https://developer.mozilla.org/en-US/docs/Web/JavaScript/Reference/Global_Objects/String/length)

Verified similarity equals the union of eligible submitted word positions covered by accepted lexical alignments divided by eligible submitted word positions. Exact wins over near-exact at overlapping positions. Quotation and bibliography eligibility may change both counts. Source and match filters affect the numerator. Apply minimum length to each accepted match before taking the union. A source filter updates the sources included in the view, while the report retains original searched coverage. Use an unavailable state for missing comparable coverage and a separate state for an empty denominator. Semantic candidates stay outside verified score calculations. [Scoring and fixtures](EVALUATION.md#score-oracle)

## Ownership and trust

Uploaded submissions start private. A private source is created through an explicit import or selection action and remains scoped to the user. Keep retrieved public sources and their license provenance distinct from private content. Share reports only through explicitly authorized and revocable grants introduced in I08. Keep analysis and private volumes behind the API boundary. [Security design](SECURITY.md)

### Document storage

PostgreSQL records an owner and lifecycle state for each document. Each immutable version has a generated UUID, sequence number, media type, size, and SHA-256 digest. `DocumentStore.create` is the server-side entry point for already validated bytes. It records a staged document before writing the first version to the local adapter, then marks the document ready after the write. A failed write or publication attempts to clean up the staged record and blob. [Public read and delete contract](../apps/api/openapi.json)

Reads match the authenticated owner, document, and version in the database. Downloads verify the stored size and digest and recheck that the version remains readable before sending an attachment. Deletion first moves the document out of the readable state. It removes each blob before deleting the database records. The owner can retry an interrupted deletion, and bytes are inaccessible through the API while cleanup is pending. [Deployment](DEPLOYMENT.md#enable-private-document-storage)

### Upload and extraction

The API accepts one multipart file or a JSON title and pasted text. It checks session ownership, write origin, body size, extension, and MIME before handing bounded bytes to the token-authenticated analysis service. A separate process validates the format and extracts text. Each new version saves its original bytes and an immutable extraction snapshot with the extraction profile. Unsupported, malformed, and over-limit uploads return errors. Empty, encrypted, and text-free documents can report their outcome without treating an absent text preview as a successful extraction. [Upload configuration](DEPLOYMENT.md#enable-document-uploads-and-previews)

TXT preserves decoded line endings and supports UTF-8 and BOM-marked UTF-16. DOCX joins body and table paragraphs and records built-in headings and explicit outline levels. PDF preserves page order and spans into the assembled original text, including pages without extractable text. Preprocessing performs compatibility normalization, case folding, whitespace collapse, and sentence and paragraph segmentation. It also records heuristic quotation, citation and bibliography ranges. Persisted mapping tuples are `[normalizedStart, normalizedEnd, originalStart, originalEnd, linear]`. Linear runs map by relative offset. An expansion or collapse maps to its full source span. All ranges are half-open UTF-16 coordinates. [Text and score contracts](#text-and-score-contracts)

The library pages through an owner-scoped list in descending creation order. Title search uses literal, case-insensitive matching. Renaming changes display metadata. Preview requests return plain extracted text, page spans, and counts for the selected version. Older stored versions without snapshots can still be downloaded. [Public API](../apps/api/openapi.json)
