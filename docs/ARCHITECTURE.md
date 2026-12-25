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

### Administration health

The authenticated administrator dashboard reads `GET /v1/admin/health`. Administrator access requires an explicit local operator grant to an existing account UUID. The API reads the current role from the session’s owner before collecting health and rechecks the session and role before returning the response. Role changes and their audit records commit together. The dashboard displays up to 20 recent changes with timestamps and actions. The database retains a subject reference while the account exists. [Operator setup](DEPLOYMENT.md#enable-administration-access) · [API contract](../apps/api/openapi.json)

The dashboard checks API and PostgreSQL readiness, the configured private analyzer’s readiness endpoint, and private storage. About every ten seconds the worker records its dispatch loop outcome and checks Redis with a bounded queue count read. A heartbeat older than 30 seconds is stale, and Redis health is unknown until a fresh heartbeat is available. The single-worker deployment publishes one heartbeat row. Persisted job counts cover queued and runnable jobs, processing jobs, expired leases, and terminal outcomes.

Provider rows show enablement from the API’s configuration and the latest observed outcome from a consented outbound discovery request. Each provider retains one observation with a status and timestamp. Opening or refreshing the dashboard sends no provider requests. Account statistics are aggregate counts of active accounts, administrators, and pending deletions. The **Storage and cleanup** section shows deployment totals for documents, original bytes, and private sources, the outcome of the last cleanup, and the number of stored files without a record. Administrative responses omit private workspace contents and individual account details. [Access boundaries](SECURITY.md#application-and-data)

### Account settings and data control

Account settings save an optional display name and an opt-in analysis inbox. The inbox shows up to 20 recent terminal outcomes from the owner's visible jobs since enabling the preference. The account stores a read-through timestamp, and the response carries job IDs, states, and timestamps. Delivery stays inside Textora.

Password changes require the current password. Account recovery uses a random single-use code generated after password confirmation while signed in. The server stores its digest and replaces it when a new code is issued. Password change and reset both clear the code and revoke all sessions in the same transaction. Sign-in takes the account lock and checks the verified password hash again before creating a session. [Recovery guidance](https://cheatsheetseries.owasp.org/cheatsheets/Forgot_Password_Cheat_Sheet.html)

The account export streams a versioned JSON record array using bounded reads with backpressure. It includes the profile, labels and assignments, owned documents and verified original bytes encoded as base64, extraction snapshots, source text and provenance, jobs, accessible reports, and batches. Credential material, deployment telemetry, and shared provider cache entries stay outside the archive. The stream reads live data, so changes during download can affect its contents. A revoked session or unreadable original can interrupt it. A complete archive parses as one JSON document.

Account deletion requires the current password and the typed confirmation. The API first records deletion intent, restricts account sessions to account status, sign-out and deletion, and excludes the account from report and share access. The account lock fences new document reservations. Document locks fence in-flight publication against cleanup of original and staged blobs. Deleting the user then cascades to remaining workspace rows and credentials. An interrupted cleanup can resume with the account password, and scheduled cleanup finishes a deletion that started more than an hour ago. Existing downloads and operator backups follow local handling and retention policies. [Account API](../apps/api/openapi.json)

## Frontend foundation

The Vite entry point mounts React, React Router, and the TanStack Query provider. The routes cover the welcome page, live API status, registration, sign-in, and the protected account page. The browser client validates readiness and account responses, bounds requests, and sends them to the configured same-origin prefix. The status page shows loading, success, and failure and lets the user recheck.

The browser checks the HttpOnly session through `/v1/auth/me`. TanStack Query holds the account in memory and rechecks active sessions on window focus, reconnect, and once per minute while the app is visible. Successful sign-in and logout update the shared session state for both desktop and mobile navigation. A 401 clears the account and sends a visitor on the account page to sign in. An unavailable session check offers a retry. React Hook Form manages the credential fields and their validation feedback.

The shared UI workspace provides buttons, cards, and badges. Tailwind builds their styles against semantic light and dark tokens. The shell shares one navigation definition between a collapsible desktop sidebar and a native modal drawer below 52rem. It focuses the main landmark after route changes. A reusable content layout provides page headings and descriptions. [Frontend setup](DEPLOYMENT.md#run-the-frontend)

The header theme selector defaults to System and follows changes to the operating system’s preference. Explicit Light or Dark settings override it. The browser stores the selection locally, and the resolved theme applies across routes through the document’s `data-theme` attribute.

## Workspace dashboard

The protected dashboard reads `GET /v1/dashboard` for the session owner. One parameterized PostgreSQL statement reads the counts and recent lists from one snapshot. It counts ready documents with versions, visible jobs, queued or running jobs, and accessible saved reports. The job and report rows use the same document, reference, and private source ownership checks as the corresponding detail routes. The response includes up to five reports and eight activity entries. [API contract](../apps/api/openapi.json)

Report summaries show the saved lexical similarity and source coverage when present. Activity uses the creation times of documents, queued jobs, and saved reports. It shows current document titles and reflects deletions or changes in access on the next read. The browser scopes dashboard results to the signed-in owner and discards them when that account changes.

## Document organization and batch operations

Each library has a private directory of folders and tags. A ready document can have one folder and up to ten tags. PostgreSQL foreign keys include the owner on both sides of each assignment, and deleting a label clears its assignments. The list combines title, folder, and tag filters with stable keyset paging in newest, oldest, or title order. [API contract](../apps/api/openapi.json)

Batch upload accepts up to five multipart files within a 24 MiB request. A malformed or over-budget request is rejected before extraction. The server processes eligible files sequentially through the existing bounded extractor and staged blob storage. Files are limited to 10 MiB each and have independent outcomes. A repeated file with the same bytes as an earlier saved item in the same request links to that item. Single-file, source, and batch uploads share one API-process admission slot.

Batch analysis accepts up to five owned document versions and shared private references. Job admission, its idempotency key, and ordered outcomes commit in one PostgreSQL transaction. Repeating the same request with the same key retrieves its batch. The per-account active job limit covers single and batch submissions. It defaults to ten, and the operator can change it. The worker continues to run one job per process. Batch reads resolve job outcomes through the current ownership scope, so a removed job becomes unavailable. The browser lists the ten most recent batches and can open an earlier batch by its saved link.

## Analysis workflow

1. Authorize and validate the upload or pasted text, then save a private immutable version. Treat file payloads and extracted strings as untrusted.
2. Select explicitly authorized reference versions or private repository sources. Persist the analysis configuration and job before dispatch. Send an opaque job ID to Redis. Poll the API for real stage transitions.
3. The worker verifies current access, claims the job, and calls internal analysis operations. Extract page boundaries where supported, index comparable passages, find lexical candidates, extend exact matches, and align bounded near-exact candidates. A connected job may also compare retrieved text that passes access and license checks.
4. Persist versioned source evidence, provenance, token counts, coverage, outcomes, and settings. Publish a report and its terminal state together in PostgreSQL. An authorized report read applies filters to the saved findings. Exports use the same settings and score calculation.

Use a deterministic queue ID per dispatch and reconcile enqueue failures from persisted job state. Protect state transitions and final report publication against duplicate worker delivery and cancellation. Check access at job creation, when resolving input data, and on report/export access. Bound or cancel individual stages and save partial results with the actual coverage when appropriate.

### Local analysis jobs and reports

`POST /v1/analysis-jobs` accepts one ready owned version and up to 20 distinct indexed private sources or other owned document versions. Document references point directly to saved extraction snapshots. The transaction records the selection and original filters before returning 202. The owner can have up to ten active jobs by default. The worker polls PostgreSQL for eligible deliveries and publishes only a job ID and generation to BullMQ. It uses a deterministic queue ID so repeated dispatch and Redis restarts can be reconciled from PostgreSQL.

The worker records `preparing`, `comparing`, and `scoring` from observed work. Progress counts completed source attempts. It resolves source ownership again before making bounded analyzer calls, and records coverage per source and comparison mode. PostgreSQL claims use a 90-second lease and a generation that changes on recovery or retry. Transient failures without usable evidence and expired claims can retry up to three attempts. Cancellation updates the durable state immediately. A running analyzer call can finish within its timeout, and a worker that lost its lease or was canceled cannot publish a report.

One transaction writes the report and its terminal state. Complete and partial reports store the document version and file hash, source text hashes and provenance, extraction and matching profiles, settings, per-mode coverage, original UTF-16 evidence, and the initial score. Deleting a submitted document cascades to its jobs and reports. Deleting a reference document removes jobs and reports that used its versions. Job and report access checks the ownership and readiness of both submitted and reference versions. Report reads also verify source ownership. Recalculating scores reads the saved word layout and evidence and preserves the initial report. [API contract](../apps/api/openapi.json)

The browser opens analysis creation from the document details or the signed-in analysis history. It selects from paginated owned library versions and indexed private sources, applies the saved match types, minimum length and exclusions, and submits IDs and settings. The progress page polls while a job is active and exposes cancellation, retry and report links as the observed state permits. The report overview endpoint returns saved counts and coverage without transferring passage evidence. An overview with insufficient coverage or no eligible words displays the specific unavailable state. [API contract](../apps/api/openapi.json)

The report reader uses the document preview for the report's exact version and renders the immutable extracted text in parts of roughly 20,000 UTF-16 units. Parts preserve supplementary characters at their boundaries. Previous and next controls walk saved matches in document order, retain overlapping evidence, and move focus to the selected text. The saved settings determine the score. [API contract](../apps/api/openapi.json)

The source panel requests saved provenance, per-mode coverage and submitted match ranges through the same authorization checks as the full report. The API counts each source's unique eligible matched words using the saved settings and shared scorer. Sources may match the same words, which the overall score counts once. Selecting a source limits the reader to that source's highlights. While viewing all sources, match navigation updates the displayed provenance and coverage for the active match. [API contract](../apps/api/openapi.json)

The comparison view requests one saved occurrence by its source and its position in that source's match list. The API rechecks report ownership and the selected inputs, and expands each original passage from its immutable text up to 4,000 UTF-16 units. The saved excerpt remains available if a snapshot cannot be used. Nearby citation markers come from the submitted or library reference snapshot. Imported private sources retain their extracted text and passage ranges, so their comparison shows unavailable citation metadata. New near-exact comparisons save original ranges for each alignment step. Older reports still show the saved operations and word positions. [API contract](../apps/api/openapi.json)

Report filters request an authorized view calculated from the saved word layout and alignments. A single response carries the score, per-source counts, and eligible evidence. The reader masks excluded words and skips matches without eligible aligned words. Each visible match retains its original occurrence index for comparison. The browser applies the returned view as a unit and can restore the saved view. Searched coverage and the persisted report are retained. [API contract](../apps/api/openapi.json)

The PDF export accepts the active view filters and uses the same report projection as the reader. It includes the verified score, searched coverage, source outcomes and counts, and up to two excerpts per match type per source. It renders the first eligible submitted run alongside the saved source excerpt, with original match ranges and the total available match count. Text excerpts are bounded to 240 UTF-16 units. The API builds the attachment in memory, checks ownership again before delivery, and uses the saved report timestamp for reproducible PDF metadata. Exports for older reports identify the submission by its saved document ID. [API contract](../apps/api/openapi.json)

### Report exports and private links

CSV, JSON, HTML, and print-friendly HTML use the same filter validation, scorer, coverage and bounded evidence policy as PDF. Exports retain source attribution and the half-open UTF-16 ranges of sampled matches. CSV protects formula-like text fields, and HTML escapes recorded content and uses a restrictive content policy. The print HTML has a print stylesheet and can be printed from a browser. Owned exports can include private source evidence. External excerpts require recorded eligible rights and attribution. [Data source policy](DATA_SOURCES.md) · [API contract](../apps/api/openapi.json)

An owner can explicitly create a private link from the current report view. The grant records the filtered similarity score, settings, aggregate searched coverage, and save time. Available durations are one hour, 24 hours, and seven days, with up to ten active grants per report. The browser puts the bearer token in the link fragment and sends it in a same-origin JSON body to open the grant. The API stores the digest, rechecks report visibility and expiry at read time, and returns the same unavailable response for a missing, expired or revoked token. The public response contains aggregate data only. Removing the report cascades to its grants. [API contract](../apps/api/openapi.json)

### Analysis history and reanalysis

The analysis list supports a document-scoped view. Saved job settings, document versions, and reports remain attached to their original jobs. The configuration read resolves accessible private references and counts any that are no longer usable. Reviewing and submitting those settings creates a separate job through normal analysis admission. The form shows historical connected providers and phrase, and a new connected search requires fresh provider selection, a phrase, and consent.

The history filter also accepts a published version of the selected document. Opening a version or starting a new analysis from its history uses that version's ID. Report reads and reanalysis continue to use the version originally recorded by the job.

## Text and score contracts

The immutable extracted text is the display and evidence coordinate space. Each normalized token maps to one or more original text ranges. Preserve page bounds, headings, quotations, citations, and bibliography ranges where extraction supports them. Persist half-open UTF-16 offsets as `[start, end)` for submitted and source text, so the browser can slice the same spans the service matched. Convert Python indices at the serialization boundary and test supplementary characters, combining sequences, normalization expansion, and line endings. [Python Unicode normalization](https://docs.python.org/3/library/unicodedata.html) · [JavaScript string length](https://developer.mozilla.org/en-US/docs/Web/JavaScript/Reference/Global_Objects/String/length)

Verified similarity equals the union of eligible submitted word positions covered by accepted lexical alignments divided by eligible submitted word positions. Exact wins over near-exact at overlapping positions. Quotation and bibliography eligibility may change both counts. Source and match filters affect the numerator. Apply minimum length to each accepted match before taking the union. A source filter updates the sources included in the view, while the report retains original searched coverage. Use an unavailable state for missing comparable coverage and a separate state for an empty denominator. Semantic candidates stay outside verified score calculations. [Scoring and fixtures](EVALUATION.md#score-oracle)

The `lexical-score-v1` denominator uses the matcher’s original word ranges. A word is ineligible if its range intersects an active quotation or bibliography exclusion. Exact matches contribute their entire submitted interval. A near-exact alignment contributes equal and substituted pairs, with no credit for gaps. The score keeps the integer numerator and denominator so display rounding cannot change a recalculation. Academic integrity decisions require review of the evidence and its context. [Score oracle](EVALUATION.md#score-oracle)

## Ownership and trust

Uploaded submissions start private. A private source is created through an explicit import or selection action and remains scoped to the user. Keep retrieved public sources and their license provenance distinct from private content. Share reports only through explicitly authorized and revocable grants introduced in I08. Keep analysis and private volumes behind the API boundary. [Security design](SECURITY.md)

### Document storage

PostgreSQL records an owner and lifecycle state for each document. Each immutable version has a generated UUID, sequence number, media type, size, and SHA-256 digest. `DocumentStore.create` is the server-side entry point for already validated bytes. It records a staged document before writing the first version to the local adapter, then marks the document ready after the write. A failed write or publication attempts to clean up the staged record and blob. [Public read and delete contract](../apps/api/openapi.json)

Reads match the authenticated owner, document, and version in the database. Downloads verify the stored size and digest and recheck that the version remains readable before sending an attachment. Deletion first moves the document out of the readable state. It removes each blob before deleting the database records. The owner can retry an interrupted deletion, scheduled cleanup also completes it, and bytes are inaccessible through the API while cleanup is pending. [Deployment](DEPLOYMENT.md#enable-private-document-storage)

### Account limits

Each account has limits on original file bytes, documents, private sources, and active analyses. The API checks them in the transaction that reserves the new item, while holding the account row lock, so concurrent requests see each other's reservations. Staged documents, version uploads in progress, and documents awaiting deletion count until their files are settled. A request over a limit returns 409 with `STORAGE_LIMIT_REACHED`, `DOCUMENT_LIMIT_REACHED`, or `SOURCE_LIMIT_REACHED`. In a batch, only the files over the limit are rejected. Importing a source that already exists reuses it at any usage. Lowering a limit keeps existing items and blocks additions until usage falls.

`GET /v1/auth/account/usage` returns the owner's usage, limits, and configured retention period. The storage limit covers original files. Extracted text, sources, and reports live in PostgreSQL and are bounded by the per-item limits. [Limit configuration](DEPLOYMENT.md#configure-limits-cleanup-and-retention) · [API contract](../apps/api/openapi.json)

### Cleanup and retention

The analysis worker runs cleanup when it starts and then hourly. After a failed or incomplete run it tries again in five minutes. Each run performs these tasks:

- Finish account deletions, uploads, and version uploads that were interrupted more than an hour ago. An upload transaction ends within 30 seconds, so work in progress is outside this window.
- Finish document deletions that were interrupted.
- Remove expired sessions, report links, and cached public sources.
- Delete finished analyses older than the retention period, if the operator set one. Reports, private links, reference checks, and notifications go with the analysis. Queued and running analyses are kept.
- Count stored files that have no database record and are more than an hour old.

Deletions use the same locks and order as owner requests, so a repeated or overlapping run is harmless. File tasks handle up to 500 items per run. A file that cannot be removed keeps its record for a later run and leaves the other items unaffected. `MaintenanceRun` stores counts and failed task names for the last 50 runs, without account or document identifiers.

Files without a record are reported and kept, because a restored database or a wrong storage path can make valid files look unknown. Only the operator command removes them. [Operator command](DEPLOYMENT.md#configure-limits-cleanup-and-retention)

### Document versioning and comparison

An owner can append a PDF, DOCX, or TXT file to a ready document. A committed upload reservation tracks its private storage key. A document row lock fences deletion while the API writes the blob, allocates the next version number, and publishes a new immutable extraction snapshot. Failed publication attempts remove the reservation and its blob. If that is interrupted, scheduled cleanup removes the reservation and its blob after an hour. Document deletion also removes reserved upload keys. Previously published versions stay readable while upload processing is in progress. The version list is paged by descending version number.

The comparison reads two selected versions and their latest accessible saved reports from one database snapshot. It tests the full extracted text for equality. A line diff preserves the original text and covers up to the first 200 lines and 12,000 UTF-16 units of each version. The result signals truncation or unavailable text explicitly. Saved scores, match settings, and source coverage are shown together for each version. Comparisons retain the original reports and use the same owner and reference checks as report detail reads. [API contract](../apps/api/openapi.json)

### Upload and extraction

The API accepts one multipart file or a JSON title and pasted text. It checks session ownership, write origin, body size, extension, and MIME before handing bounded bytes to the token-authenticated analysis service. A separate process validates the format and extracts text. Each new version saves its original bytes and an immutable extraction snapshot with the extraction profile. Unsupported, malformed, and over-limit uploads return errors. Empty, encrypted, and text-free documents can report their outcome without treating an absent text preview as a successful extraction. [Upload configuration](DEPLOYMENT.md#enable-document-uploads-and-previews)

TXT preserves decoded line endings and supports UTF-8 and BOM-marked UTF-16. DOCX joins body and table paragraphs and records built-in headings and explicit outline levels. PDF preserves page order and spans into the assembled original text, including pages without extractable text. Preprocessing performs compatibility normalization, case folding, whitespace collapse, and sentence and paragraph segmentation. It also records heuristic quotation, citation and bibliography ranges. Persisted mapping tuples are `[normalizedStart, normalizedEnd, originalStart, originalEnd, linear]`. Linear runs map by relative offset. An expansion or collapse maps to its full source span. All ranges are half-open UTF-16 coordinates. [Text and score contracts](#text-and-score-contracts)

### Structured citation extraction

The `ieee-apa-citations-v2` snapshot profile records bracketed reference numbers and intervals, APA narrative and parenthetical author–year groups, and reference entries under a recognized heading. Citation markers can span line wraps within a paragraph and retain their original line endings in half-open UTF-16 ranges. Author spelling and year suffixes are preserved in candidate keys. A located bibliography entry with incomplete structure has a null key.

The extractor retains up to 2,000 citations, 2,000 references, and 32 targets per citation. It signals truncation when a recognized group exceeds a count limit and keeps its bounded prefix. The report citation endpoint pages the authorized submitted version’s citations and references independently. Stored `ieee-apa-citations-v1` results remain readable, and snapshots without structured metadata return an unavailable state. The endpoint returns coordinates for the authorized document preview. Proximity and scoring use the flat marker spans from preprocessing. [Report citations contract](../apps/api/openapi.json) · [APA in-text citation guidance](https://apastyle.apa.org/style-grammar-guidelines/citations/basic-principles/parenthetical-versus-narrative) · [IEEE reference guide](https://journals.ieeeauthorcenter.ieee.org/wp-content/uploads/sites/7/IEEE_Reference_Guide.pdf)

### Citation linking

The `citation-links-v1` report read joins detected citations to the submitted version’s bibliography. Numbered targets use their inclusive number interval. Explicit author–year targets use the ordered author names and exact year token, including letter suffixes. Name matching normalizes Unicode composition, case, whitespace, and curly apostrophes while preserving accents. An `et al.` target uses the first surname and year and considers references with at least three parsed authors.

References with equal normalized keys carry a duplicate-key flag. An ambiguous target returns candidate reference indices and original UTF-16 ranges. A reference uniquely matched by one detected citation stays linked when it also appears among ambiguous candidates. A known unmatched target is missing from a complete parsed bibliography. An absent or incomplete bibliography leaves unmatched targets unresolved. Unused references are entries with no detected use. Truncated citation extraction leaves otherwise unused entries unresolved.

The linking response pages citations and references independently and includes totals for the full detected collections. Each target supplies up to 16 candidate references and 16 unmatched number ranges. It marks capped details while retaining exact counts. Linking reads the immutable snapshot and creates no new persistence. [Report citation contract](../apps/api/openapi.json)

### Reference verification

The owner can read a bibliography entry’s verification state by its zero-based report reference index. A same-origin POST approves the exact normalized DOI from that entry for one Crossref request. GET, citation linking, and ordinary analysis never start DOI lookups. Verification requires both discovery flags. The API uses the existing Crossref pacing, response limits, and metadata adapter. [API contract](../apps/api/openapi.json) · [Crossref lookup profile](DATA_SOURCES.md#crossref-lookup-profile)

The `crossref-reference-verification-v1` profile compares the title and ordered author names locally. It recognizes common APA entries and quoted IEEE titles. Personal author comparisons use family names, including particles, while organizational authors use the organization name. Both fields must match for `verified`. A differing comparable field yields `mismatch`. Missing fields, a missing or ambiguous DOI, and Crossref 404 responses yield `unresolved`. Provider failures, cooldown, and disabled verification yield `unavailable`.

An observed metadata record is saved once per report reference, including the original comparison fields, provider endpoint, observation time, and response fingerprint. Reads return that observation even if discovery is disabled later. Provider failures and Crossref 404 responses remain retryable. Reference verification data is deleted with the private report. Its state concerns the reference’s bibliographic metadata. [Crossref metadata fields](https://github.com/CrossRef/rest-api-doc/blob/master/api_format.md)

### Citation review

The **Citation review** panel loads the owner-scoped citation links on demand. Citations and bibliography entries page independently. Locate controls focus the matching range in the submitted-text reader, including a later text part. Reference verification previews the saved DOI, asks for explicit approval to send it, and displays the retained Crossref evidence. Truncated extraction and older snapshots have explicit coverage states. [API contract](../apps/api/openapi.json)

### Writing analysis

The bounded Python extraction worker saves `writing-metrics-v1` and `english-feedback-v1` with the document version. The English eligibility check samples at most 240 words with dictionary recognition and common English function words. It estimates Flesch Reading Ease and Flesch–Kincaid grade using deterministic syllable counts and the existing sentence and paragraph ranges. Metrics exclude the identified bibliography, URLs, and email addresses. The repetition list counts normalized words and omits common function words. [Flesch formulas](https://support.microsoft.com/en-us/word/get-your-document-s-readability-and-level-statistics-in-microsoft-word)

Grammar checks cover select adjacent repeated words, modal verbs followed by “of”, and simple subject–verb agreement. Spelling uses a pinned English dictionary, a single-edit search, and frequency ordering with a deterministic tie break. It skips proper-name-shaped tokens and words outside the profile’s length and character rules. Feedback omits detected quotations, citations, bibliography entries, and links. Spelling checks at most 200 distinct unknown words, and all feedback is capped at 200 suggestions. Ranges refer to original half-open UTF-16 offsets. [Spelling library](https://pypi.org/project/pyspellchecker/0.8.4/)

The owner-scoped report API returns metrics, suggestions, and coverage states from the authorized submission snapshot. The **Writing feedback** panel groups grammar and spelling, keeps original context in the reader, and focuses each selected range. Earlier snapshots without writing metadata report unavailable. [API contract](../apps/api/openapi.json)

### Experimental AI writing assessment

The internal analyzer exposes a token-protected experimental assessment endpoint when the operator supplies the pinned classifier directory. It verifies artifact size and digest, uses the CPU execution provider with two threads, and scores each eligible passage independently in the bounded worker. The profile uses 128–512 tokenizer positions including special tokens. Input may supply original UTF-16 exclusion ranges for known document structure. The plain-text profile also recognizes bibliography sections, quotations, fences, tabular lines, and some code and heading patterns. It limits review to 32,768 UTF-16 units and twelve windows and reports partial coverage. Language and extraction checks are conservative heuristics. [H01 scoped input](EVALUATION.md#h01-cpu-model-feasibility)

**AI writing assessment** uses an owner-scoped report read. The shipped policy returns unavailable pending independent evaluation. A reviewed release policy gates any request to the analyzer, limits the report path to plain-text submissions, and projects passage states without raw model scores. The browser handles available, uncertain, unsupported, and unavailable states and navigates to original report text. [Public API contract](../apps/api/openapi.json) · [H04 evaluation status](EVALUATION.md#h04-evaluation-status)

The library pages through an owner-scoped list in descending creation order. Title search uses literal, case-insensitive matching. Renaming changes display metadata. Preview requests return plain extracted text, page spans, and counts for the selected version. Older stored versions without snapshots can still be downloaded. [Public API](../apps/api/openapi.json)

### Private source repository

`SourceDocument` stores an owner’s original extracted text, its SHA-256 digest, and the extraction and segmentation profiles. The unique key combines the owner, text digest, and both profiles. Text equality is verified before reusing a record. The first successful write preserves its passage layout, and later writes can attach distinct provenance to the same source. Identical provenance is recorded once. `SourceProvenance` records whether the owner supplied a file or pasted text, the title, media type, original file digest when applicable, and any declared license.

`SourcePassage` stores ordered half-open UTF-16 ranges into the original source text. The repository checks that ranges fit the text and preserve supplementary characters. Prisma writes a new source, initial provenance, and passages in one transaction. Reads match the owner and source ID, including paginated passage and provenance reads. `DELETE /v1/sources/:sourceId` removes a source, its passages and provenance, and the owner’s analyses that used it. Removing an account cascades to the same records. [Data source policy](DATA_SOURCES.md#local-mode)

Source import uses the local analyzer and its paragraph ranges. Only explicit requests to `/v1/sources` create comparison sources. They accept multipart files or pasted text, optionally with a license declaration. The result identifies the source to select. List and detail requests expose indexed sources and primary provenance for the signed-in owner.

The lexical index stores distinct NFKC-normalized, lowercased words per passage in a PostgreSQL GIN-indexed array. Lookup requires every query word within a passage of the selected source and returns original UTF-16 ranges. Import publishes the index after its transaction succeeds. Retrying the same import builds any missing index. An explicit rebuild replaces terms from stored text and passage ranges while preserving their identity and provenance. [API contract](../apps/api/openapi.json)

### Exact matching

The authenticated exact-match endpoint compares one owned document version with one explicitly selected indexed source. The API reads both immutable texts under the same owner constraint and calls the local analyzer with the service credential. The analyzer builds an in-memory index of consecutive five-word sequences from the source and looks up each submitted sequence using token equality. The tokenizer applies NFKC, case folding, and apostrophe normalization to words and retains their original half-open UTF-16 boundaries. Punctuation between words may differ, and a passage may cross a paragraph boundary.

The `exact-alignment-v2` profile groups source seeds by their preceding normalized word. It skips seeds with matching predecessors on both sides and extends the earliest seed in each contiguous run to the first mismatch or input boundary. Extension compares equal chunks in bulk and locates the exact stopping point word by word. This yields one passage per maximal run at each alignment, including distinct occurrences of repeated phrases. Each range spans the original first and last matched words and includes the intervening text.

Each result identifies both inputs and their hashes, the matching profile, the five-word minimum, paired ranges and word positions, a word count per match, and a bounded source excerpt. The analyzer accepts up to 50,000 words per input and returns up to 1,000 passages ordered by submitted start and then source start. It marks results truncated when more maximal runs exist. C06 will calculate verified similarity from merged evidence. [API contract](../apps/api/openapi.json)

### Near-exact matching

The near-exact endpoint uses the same owned document version, indexed source, tokenizer, and worker limits as exact matching. It proposes candidates from shared two-word seeds next to a mismatch. The analyzer checks both search directions, visits rarer seeds first, and ranks the bounded candidate pairs by the Jaccard overlap of up to 16 nearby normalized words.

The `near-exact-alignment-v1` profile applies banded word-level edit distance to each candidate. A passage spans 6 to 64 words on each side, includes at least five equal words, begins and ends with equal words, and has one to six edits. At least 75% of aligned positions must be equal. Small reorders can align as insertions and deletions. Punctuation changes that leave the normalized word sequence unchanged qualify as exact matches.

Each match includes UTF-16 ranges, word starts and lengths, and runs of equal words, substitutions, insertions, and deletions. Insertions consume submitted words and deletions consume source words. When both directions produce the same pair of ranges, the analyzer keeps the alignment with fewer edits and then more equal words. The API returns up to 240 UTF-16 units per excerpt in the original spelling and punctuation. [API contract](../apps/api/openapi.json)

For each direction the analyzer omits seeds occurring over 32 times in either input, ranks up to 2,048 candidate pairs, and aligns up to 256. It signals omitted candidates with `candidateSearchTruncated` and output beyond 128 distinct alignments with `outputTruncated`. Edits need a shared two-word seed near a change and matching context on both sides. Dense edits, frequent phrases, and larger moves can fall outside this profile. [Evaluation](EVALUATION.md#similarity-and-discovery-gates)

## Discovery provider contract

The server-side `@textora/api/discovery-runtime` entry point provides a runtime shared across jobs in one process. A caller starts a job with a consent callback for the named provider and operation and an optional cancellation signal. The runtime checks operator settings and consent before dispatch, rechecks consent at request reservation, and discards results when consent is revoked in flight. A provider reserves a request immediately before sending it. The runtime records `requestsSent` and distinguishes local skips, provider outcomes, timeouts, and cancellation. The configured deadline and request caps apply across a job. [Discovery configuration](DEPLOYMENT.md#discovery-provider-configuration)

The normalized candidate carries bibliographic fields and versioned provider evidence. It can contain a reported license or full-text link with rights marked as unverified. Crossref evidence contains the normalized DOI, the metadata endpoint with the operator contact removed, the observation time, and the SHA-256 of the response body. A 404 means Crossref did not resolve the DOI in that request. A successful lookup records the bibliographic metadata Crossref reports for the DOI. Verified similarity requires authorized extracted source passages and alignment. [Data sources](DATA_SOURCES.md#from-discovery-to-evidence)

The worker shares the PostgreSQL reservation ledger across jobs and processes. The ledger holds the precharged amount through interruptions and uses a reservation lease to fence stale settlements. OpenAlex's free quota check shares the search cadence and carries only the optional provider credential. `requestsSent` counts dispatched catalog searches and DOI lookups. [OpenAlex search profile](DATA_SOURCES.md#openalex-search-profile)

The Europe PMC adapter builds an approved PMC EFetch target from the catalog PMCID. The isolated JATS parser confirms the identifier and license before use. A public cache keyed by retrieval URL stores licensed text, digests, extraction profile, license, retrieval time, and expiry independently of account and job data. The worker deduplicates candidates by DOI and URL and verified sources by extracted text digest before comparison. [Europe PMC article profile](DATA_SOURCES.md#europe-pmc-article-profile)

The SearXNG adapter sends the approved search phrase in a form body to the configured origin. It uses the shared pacing ledger and records first-page coverage from the returned rows and reported engine names. Search results carry unverified metadata for the retrieval and evidence stages. [SearXNG search profile](DATA_SOURCES.md#searxng-search-profile)

Connected jobs bind an explicit phrase and provider selection to the owned immutable extraction. The API and worker check phrase eligibility, and the worker checks the job lease and ownership before discovery, network retrieval, and report publication. The connected worker runs the lexical matchers on verified text with the same filters and offsets as local jobs. Reports stay partial to communicate bounded external coverage and include provider and retrieval outcomes, verified source provenance, and any real matches. The progress endpoint returns the connected flag, and the approved phrase stays in the private job settings. [API contract](../apps/api/openapi.json)

## Semantic embedding profile

F01 selects the pinned float32 ONNX MiniLM model and tokenizer for local English passage embeddings. The optional Python runner verifies local artifacts, uses the CPU execution provider, and accepts up to eight passages per batch. It uses 256 tokens including special tokens, attention-mask mean pooling, and L2 normalization to produce 384-dimensional vectors. [Artifact manifest](../services/analysis/textora_analysis/embedding_models.json) · [F01 evaluation](EVALUATION.md#f01-cpu-embedding-feasibility)

F02 adds explicit indexing for an owned private repository source. It reads original paragraph spans, splits them at UTF-16 boundaries, and commits up to 32 covered windows to pgvector after inference succeeds. The source and embedding profile key the set. Rebuilds replace only that profile in one transaction, and source deletion cascades to vectors. Partial indexing records the source limit and tokenizer truncation. [API contract](../apps/api/openapi.json)

F03 ranks by exact cosine distance within the selected, owner-scoped source set. A query uses up to eight windows. Ranking deduplicates each source passage, breaks ties by source ID and ordinal, and reports the compared coverage. F04 reviews candidates on demand alongside the saved report, using current ownership checks and original, bounded excerpts with provenance. Lexical scores, saved matches, filters, and PDF exports use lexical evidence exclusively. F05 measured the locked profile and keeps semantic review disabled after the precision gate failed. [F05 evaluation](EVALUATION.md#f05-held-out-semantic-evaluation)
