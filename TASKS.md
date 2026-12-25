# Textora milestone roadmap

Use **Pending**, **In progress**, **Blocked**, or **Completed**. Work in milestone order and satisfy the listed prerequisites. The last completed milestone and the next assignment are recorded in [project status](PROJECT_STATUS.md). A phase gate includes the acceptance requirements of the preceding work.

## Phase A — Project foundation

| ID | Objective | Depends on | Implementation tasks | Tests | Acceptance | Status |
| --- | --- | --- | --- | --- | --- | --- |
| A01 | Repository inspection and technical feasibility | — | Inspect the worktree and toolchain. Review licenses and free providers. Record architecture, scope, evaluation and deployment decisions. | Planning documents, milestone graph, local links and cross-runtime offset checks. | Document a practical development plan and record open verification gates. | Completed |
| A02 | Monorepo initialization | A01 | Set up npm workspaces, TypeScript, linting, formatting, shared config, Python tooling, lockfiles, Git ignores, environment examples and the project license. | Workspace commands, clean dependency resolution and baseline automated checks. | A new checkout can install from locks and run the foundation checks. | Completed |
| A03 | Local infrastructure | A02 | Set up Compose, PostgreSQL and pgvector, Redis, health checks and isolated test state. | Start services and verify connectivity, a pgvector query, and health checks. | Development and test instances start and remain isolated. | Completed |
| A04 | Backend and analysis service foundation | A03 | Initialize Express and FastAPI with validated configuration, health endpoints, structured logs and consistent errors. | API and Python health and error responses. | Both services start with valid configuration and expose documented health checks. | Completed |
| A05 | Frontend foundation | A04 | Initialize React/Vite, routes, theme tokens, UI primitives, API client and queries. | App render, routing, theme and API client behavior. | The frontend builds and its routes load with the configured API base. | Completed |
| A06 | Application shell | A05 | Add shared layouts, responsive sidebar and header, mobile navigation and themes. | Navigation, keyboard access and desktop/mobile layouts. | Shell supports supported viewport sizes and both themes. | Completed |
| A07 | Continuous integration foundation | A06 | Configure GitHub Actions, Vitest, Pytest, Playwright and root quality-check scripts. | Execute the initial quality gate on a clean environment. | CI reports reproducible results for the implemented workspaces. | Completed |

## Phase B — Authentication and documents

| ID | Objective | Depends on | Implementation tasks | Tests | Acceptance | Status |
| --- | --- | --- | --- | --- | --- | --- |
| B01 | User accounts and sessions | A07 | Add user and session persistence, password hashing, registration, sign-in, logout and revocation. | Valid and invalid login, session rotation, CSRF and protected routes. | Session access is authenticated and revocation invalidates access. | Completed |
| B02 | Authentication interface | B01 | Build registration, sign-in, logout and accessible validation and feedback. | Form states, auth errors, redirects and session-aware navigation. | Users can sign up and manage a session through the UI. | Completed |
| B03 | Secure document storage | B02 | Model document ownership and versioning. Implement private storage, generated identifiers and lifecycle operations. | Ownership, paths, access isolation and storage failures. | The API can store and serve a file only to an authorized principal. | Completed |
| B04 | Document upload API | B03 | Accept PDF, DOCX, TXT and pasted text. Enforce format and size validation and persist private documents. | Supported inputs, invalid signatures, size limits and cross-user access. | Authorized uploads safely create a retrievable document record. | Completed |
| B05 | Upload interface | B04 | Build accessible file picker, drag and drop, pasted text, upload progress and error recovery. | Supported inputs, progress, form validation and retry. | Users can submit files or text through accessible upload controls. | Completed |
| B06 | TXT and DOCX extraction | B05 | Implement bounded decoding and safe DOCX parsing with paragraph boundaries and document statistics. | Valid, malformed, empty and size-limit fixtures. | Supported files extract useful text and fail predictably at declared limits. | Completed |
| B07 | PDF extraction | B06 | Add PDF text and page boundaries with encrypted, malformed and scanned-input handling. | Multi-page PDFs, empty and encrypted PDFs, resource limits and offsets. | Readable PDF text preserves page boundaries and unsupported cases report a clear status. | Completed |
| B08 | Text preprocessing and offsets | B07 | Normalize and segment text, identify quote/citation/bibliography spans, and map offsets. | Unicode expansion, supplementary characters, line endings and span round-trips. | Normalized findings locate the original text accurately in both runtimes. | Completed |
| B09 | Document library baseline | B08 | Add document list, search, details, preview, rename and delete. | CRUD, search, empty/error states, ownership and deletion. | Users can manage their own documents and associated stored files. | Completed |

## Phase C — Local similarity analysis

| ID | Objective | Depends on | Implementation tasks | Tests | Acceptance | Status |
| --- | --- | --- | --- | --- | --- | --- |
| C01 | Source repository data model | B09 | Add private sources and passages with metadata, provenance, hashes and ownership. | Repository isolation and duplicate handling. | Source records are scoped to authorized owners and retain provenance. | Completed |
| C02 | Source import and indexing | C01 | Import authorized sources, extract segments and build lexical indexes. | Index creation, duplicate import, retrieval and rebuild fixtures. | An authorized source can be imported, indexed and selected for comparison. | Completed |
| C03 | Exact matching baseline | C02 | Add word n-gram indexing and exact submitted/source span lookup. | Exact, partial and unrelated fixtures. | Exact passages return source evidence and correct original offsets. | Completed |
| C04 | Match extension and alignment | C03 | Extend contiguous matches, deduplicate fragments and map original ranges. | Boundaries, repeated phrases, redundant fragments and offsets. | Matching spans are maximal for the chosen alignment and accurately placed. | Completed |
| C05 | Near-exact matching | C04 | Add fuzzy candidate ranking and bounded sequence alignment. | Substitutions, insertions, deletions, reorderings and unrelated text. | Minor edits are detected with source and submitted passage evidence. | Completed |
| C06 | Match merging and scoring | C05 | Count unique eligible positions, apply exact precedence and implement scoring filters. | Overlap, multiple sources, filters, no coverage and empty denominator. | Recalculation matches the score oracle and preserves original results. | Completed |
| C07 | Local similarity benchmark | C06 | Build licensed fixtures and a reproducible matching and performance benchmark. | Run frozen local quality and CPU performance suites. | Meet the [local evaluation gate](docs/EVALUATION.md#similarity-and-discovery-gates) and publish measured results and failure cases. | Completed |
| C08 | Analysis job infrastructure | C07, A03 | Persist job settings, dispatch through BullMQ and call the Python engine. | Queue creation, processing, duplicate delivery, retry and failure. | A durable job produces local evidence via the worker. | Completed |
| C09 | Analysis progress and cancellation | C08 | Persist real stages and add status, cancellation, retry and recovery. | Stage transitions, cancellation races and worker recovery. | Authorized clients can track and control jobs with consistent terminal states. | Completed |
| C10 | Persistent similarity reports | C09 | Persist matches, evidence, algorithm versions and settings and expose authorized retrieval. | Persistence, authorization, serialization and job/report consistency. | Reports survive process restart and retain reproducible evidence and configuration. | Completed |

## Phase D — Interactive reports

| ID | Objective | Depends on | Implementation tasks | Tests | Acceptance | Status |
| --- | --- | --- | --- | --- | --- | --- |
| D01 | Analysis creation interface | C10 | Build new analysis, source selection, document-to-document comparison and settings. | Source scope, validation and analysis submission. | Users can queue a local comparison with authorized sources. | Completed |
| D02 | Analysis progress page | D01 | Present observed job stages, partial/failed results, cancellation and retry. | Progress, cancel, retry and failure-state behavior. | Users can follow a job and recover from a reported failure. | Completed |
| D03 | Report overview | D02 | Display coverage, word counts, outcomes and verified similarity breakdown. | Fixture-driven statistics and unavailable states. | The overview accurately reflects saved results and source coverage. | Completed |
| D04 | Highlighted document reader | D03 | Render extracted text with offset-based highlights and match navigation. | Unicode highlight offsets, navigation and accessible focus. | A reader can locate each supported match in the submitted text. | Completed |
| D05 | Source panel | D04 | Present provenance, source contributions, match counts and synchronized selection. | Source navigation, highlighting and metadata states. | Source selection shows corresponding evidence and coverage. | Completed |
| D06 | Side-by-side comparison | D05 | Display matched passages, differences, citation context and source links. | Comparison rendering, accessibility and match selection. | Users can review both original passages and their alignment. | Completed |
| D07 | Report filters and exclusions | D06 | Add quote, bibliography, length and source exclusions, type filters and reset. | Score recalculation, overlapping matches, exclusion and restoration. | Viewer metrics update consistently with applied filters. | Completed |
| D08 | PDF report export | D07 | Render evidence, coverage and active settings in private reproducible PDF downloads. | Generated PDF contents, filters and authorization. | Authorized export reflects the viewed report configuration. | Completed |
| D09 | Core workflow acceptance gate | D08 | Exercise local upload-to-report on desktop and mobile and fix critical defects. | Browser E2E, accessibility, security and local analysis checks. | A private, CPU-only local similarity workflow passes with real evidence and PDF export. | Completed |

## Phase E — External source discovery

| ID | Objective | Depends on | Implementation tasks | Tests | Acceptance | Status |
| --- | --- | --- | --- | --- | --- | --- |
| E01 | Provider abstraction | D09 | Specify candidate normalization, configuration, budgets, consent and provider interface. | Provider contracts and disabled-by-default behavior. | Discovery adapters can expose normalized metadata and coverage states. | Completed |
| E02 | Crossref integration | E01 | Normalize DOI lookups and metadata and apply free-pool policy. | Valid, unresolved, limited and unavailable responses. | DOI metadata can be verified against recorded provider evidence. | Completed |
| E03 | OpenAlex integration | E02 | Add academic discovery and bounded, shared free-usage accounting. | Candidate normalization, pacing, failures and budget enforcement. | Adapter operation is limited to the configured free allowance. | Completed |
| E04 | Open-access research retrieval | E03 | Add license-aware arXiv or approved alternative adapter against fixtures. Enable live fetching after E06. | Permitted source, missing rights, unavailable full text and malformed content. | The research adapter distinguishes eligible full text from discovery metadata. | Completed |
| E05 | Public web discovery | E04 | Add operator-configured SearXNG, bounded queries and normalized results. | Parsing, disabled formats, budgets and provider failures. | Consent-driven discovery reports actual search outcomes. | Completed |
| E06 | Safe source retrieval | E05 | Implement controlled public fetching, redirect and DNS protections, limits, and bounded extraction. | Allowed/disallowed hosts, redirects, limits and source parser failures. | Permitted public content can be retrieved with network and parser controls enforced. | Completed |
| E07 | Source caching and deduplication | E06 | Cache permitted content with expiry and deduplicate using DOI, URL and content hash. | Cache expiry, rights gating and duplicate handling. | Reuse saves fetches while preserving rights and retrieval provenance. | Completed |
| E08 | Connected similarity pipeline | E07, C10 | Integrate discovery, retrieval, alignment and report coverage. | Deterministic end-to-end external match and failure fixtures. | Verified connected findings contain real compared passages. | Completed |
| E09 | Connected analysis acceptance gate | E08 | Run opt-in live checks and record limits and actual coverage. | Connected benchmark, privacy, quotas and partial-failure tests. | Meet the [connected evaluation gates](docs/EVALUATION.md#similarity-and-discovery-gates) without a mandatory paid service. | Completed |

## Phase F — Semantic similarity

| ID | Objective | Depends on | Implementation tasks | Tests | Acceptance | Status |
| --- | --- | --- | --- | --- | --- | --- |
| F01 | Embedding model selection | E09 | Evaluate lightweight CPU models, weights, rights and resource costs. | Reproducible model loading and CPU inference. | Document model choice, constraints and measured resource usage. | Completed |
| F02 | Passage embeddings and vector storage | F01, A03 | Generate passage embeddings and persist owner-scoped versioned vectors. | Dimensions, persistence, ownership and retrieval. | Authorized passages can be indexed with the selected model revision. | Completed |
| F03 | Semantic candidate retrieval | F02 | Rank candidates with cosine similarity, bounded top-k retrieval and configurable thresholds. | Related, unrelated, hard-negative and cross-user fixtures. | Reproducible candidate rankings respect authorized source scope. | Completed |
| F04 | Semantic report integration | F03 | Surface semantic candidates with provenance and limitations. | UI, coverage and invariant verified-score tests. | Semantic findings are reviewable with no impact on the verified score. | Completed |
| F05 | Semantic evaluation | F04 | Measure precision, recall, runtime and error patterns on held-out text. | Frozen related/paraphrase and hard-negative benchmark. | Meet the [semantic evaluation gate](docs/EVALUATION.md#similarity-and-discovery-gates) or keep weaker outputs disabled. | Completed |

## Phase G — Citation and writing analysis

| ID | Objective | Depends on | Implementation tasks | Tests | Acceptance | Status |
| --- | --- | --- | --- | --- | --- | --- |
| G01 | Citation extraction | F05, B08 | Identify numbered and author-year citations and bibliography entries with UTF-16 offsets. Preserve wrapped markers and report partial extraction when target limits are reached. | IEEE and APA fixtures, malformed entries, original offsets, wrapping, and target limits. | Reports can locate detected citations and references in the document. | Completed |
| G02 | Citation linking | G01 | Link citations to references and detect missing, unused and duplicate entries. | Mapping, ambiguity and duplicate cases. | Findings distinguish linked, missing and ambiguous references. | Completed |
| G03 | Reference verification | G02, E02 | Resolve supported identifiers and compare titles and authors against provider evidence. | Verified, mismatch, unresolved and unavailable responses. | Verification states trace back to actual provider metadata. | Completed |
| G04 | Citation report interface | G03 | Show findings, evidence links and citation passage navigation. | Interactions and unavailable or partial states. | Users can review and locate findings and supporting evidence. | Completed |
| G05 | Readability and writing metrics | G04 | Calculate deterministic readability, repetition, and sentence and paragraph statistics. | Known metric examples, empty and boundary input. | Versioned metrics reproduce expected results for eligible English inputs. | Completed |
| G06 | Grammar and spelling feedback | G05 | Integrate approved local language tools with offset-based feedback. | Grammar, spelling, Unicode offsets and unsupported languages. | Supported suggestions map back to original text. | Completed |
| G07 | Writing report interface | G06 | Present writing metrics, grouped suggestions and passage navigation. | Feedback workflow, accessible controls and empty states. | Users can locate each suggestion and review its context. | Completed |

## Phase H — AI writing assessment

| ID | Objective | Depends on | Implementation tasks | Tests | Acceptance | Status |
| --- | --- | --- | --- | --- | --- | --- |
| H01 | Model feasibility evaluation | G07 | Research classifier, weights and dataset rights, CPU costs and independent evaluation design. | Candidate loading, feasibility and dataset review. | Document the model decision, supported scope and locked evaluation protocol before classifier integration. | Completed |
| H02 | Local classifier integration | H01 | Add the selected candidate behind an experimental CPU interface and validate inputs. | Loading, inference interface and invalid input. | Bounded local assessment is available to the evaluation harness. | Completed |
| H03 | Passage-level assessment | H02 | Window compatible inputs, preserve offsets and support abstention. | Coverage, offsets, short text and uncertain cases. | Assessment windows map to the document with explicit eligibility. | Completed |
| H04 | Independent AI assessment benchmark | H03 | Evaluate actual errors, calibration, abstention, academic and mixed writing. | Independent dataset and subgroup results. | Enable only outputs justified by the [AI evaluation gate](docs/EVALUATION.md#ai-writing-assessment). | Blocked |
| H05 | AI assessment interface | H04 | Display experimentally supported indicators, model information and uncertainty. | Supported, uncertain, unavailable and unsupported outcomes. | The UI makes only claims supported by held-out evaluation and never determines misconduct. | Completed |

## Phase I — Complete personal workspace

| ID | Objective | Depends on | Implementation tasks | Tests | Acceptance | Status |
| --- | --- | --- | --- | --- | --- | --- |
| I01 | Dashboard analytics | H05 | Add database-backed counts, report summaries and recent activity. | Stats, ownership and empty states. | The dashboard reflects actual authorized workspace data. | Completed |
| I02 | Folders and tags | I01 | Add organization controls and document filtering and sorting. | CRUD, permissions and filtering. | Users can organize and find their own documents. | Completed |
| I03 | Batch uploads | I02 | Accept multiple files with individual status and resource limits. | Partial failure, duplicates and upload limits. | Valid files succeed independently of rejected items. | Completed |
| I04 | Batch analysis | I03, C09 | Queue multiple authorized documents with job summaries and concurrency bounds. | Limits, duplicate submission and isolated failures. | Users can monitor a bounded batch and individual outcomes. | Completed |
| I05 | Analysis history | I04 | Preserve previous configurations and results and support reanalysis. | History consistency, reanalysis and authorization. | Users can retrieve prior results and independently run a new analysis. | Completed |
| I06 | Document versioning | I05 | Add new version uploads and compare versions and results. | Version order, access isolation and comparison. | Previous versions and their reports remain reproducible and private. | Completed |
| I07 | Additional export formats | I06, D08 | Add CSV, JSON, HTML and print-friendly exports. | Export contents, filter consistency and authorization. | Formats respect current report settings and source rights. | Completed |
| I08 | Private report sharing | I07 | Define share scope and add explicit, expiring, revocable grants. | Expiry, revocation, least exposure and unauthorized access. | Private links expose only authorized report contents for their validity period. | Completed |
| I09 | Account settings and data control | I08, B01 | Add profile, password reset and management, data export, deletion and personal notifications. | Account lifecycle, recovery, data export, notification privacy and deletion completeness. | Users can manage their account and exercise personal data controls. | Completed |

## Phase J — Production readiness

| ID | Objective | Depends on | Implementation tasks | Tests | Acceptance | Status |
| --- | --- | --- | --- | --- | --- | --- |
| J01 | Administration health dashboard | I09 | Add service readiness, worker and backlog metrics, passive provider observations, account counts, and an audit of administrator access changes. | Administrator permissions, health, restricted content access, role revocation during a request, and mobile navigation. | Admins can inspect system state within approved access boundaries. | Completed |
| J02 | Storage and resource management | J01 | Add retention, cleanup, quotas and operator resource limits, including controlled guest use if enabled. | Expiry, cleanup, quotas and retention. | Resource limits and deletion are observable and enforceable. | Completed |
| J03 | Security review | J02 | Review authentication, authorization, parsing, retrieval, dependencies and sensitive data handling. | Defensive security regression suite. | Critical defects are resolved and checks are documented. | Completed |
| J04 | Accessibility review | J03 | Audit navigation, contrast, labels, report interaction and responsive workflows. | Automated accessibility checks and manual keyboard walkthroughs. | Critical workflows meet the defined accessibility targets. | Completed |
| J05 | Performance review | J04 | Profile extraction, comparison, queries and CPU model reuse. | Reproducible time and memory benchmarks. | Measured limits support documented practical deployment guidance. | Pending |
| J06 | Deployment configuration | J05 | Complete production Compose, TLS proxy instructions, secrets, health checks and volumes. | Clean installation and startup with persistent state. | A supported single-machine installation starts from documented steps. | Pending |
| J07 | Backup and recovery | J06 | Document backup and restore for database, files and required config. | Restore a representative backup and compare integrity. | Recovery is demonstrated with usable authorized documents and reports. | Pending |
| J08 | Final end-to-end review | J07 | Run full quality gates and review critical workflows on desktop and mobile. | All automated suites and manual gate checks. | No known unresolved critical functional or security defects. | Pending |
| J09 | Documentation and release | J08 | Complete installation, provider, model, licensing, benchmark, limitations and release documentation. Finalize public product, how-it-works, privacy, terms and help pages. | Follow the release checklist from a fresh checkout and verify public page navigation. | A new developer can install, run and validate Textora and users can find its policies and help. | Pending |

## Phase K — Optional institutional expansion

Phase K requires completed production readiness and explicit authorization.

| ID | Objective | Depends on | Implementation tasks | Tests | Acceptance | Status |
| --- | --- | --- | --- | --- | --- | --- |
| K01 | Organizations and memberships | J09 | Add organizations, invitations and membership lifecycle. | Membership and tenant isolation. | Organization participation is explicit and isolated. | Pending |
| K02 | Organization roles and permissions | K01 | Add scoped educator, student and administrative roles. | Role transitions and permission matrix. | Server enforces role and organization scope. | Pending |
| K03 | Classroom management | K02 | Add classroom enrollment and management. | Cross-class and cross-organization isolation. | Authorized educators can manage their own classrooms. | Pending |
| K04 | Assignment creation | K03 | Add assignment lifecycle, deadlines and visibility. | Filtering, deadlines, roles and visibility. | Educators can publish assignments in authorized classrooms. | Pending |
| K05 | Student submissions | K04 | Add submissions and resubmissions with private processing. | Upload, ownership, deadlines and version history. | Students can submit to authorized assignments and review permitted results. | Pending |
| K06 | Educator review workspace | K05 | Add authorized submission lists and evidence review. | Review navigation, private access and report scopes. | Educators can review evidence within role and assignment scope. | Pending |
| K07 | Organization source repositories | K06 | Add explicit scoped source import, provenance and repository permissions. | Tenant isolation, import authorization and removal. | Only authorized sources are eligible for organizational comparison. | Pending |
| K08 | Annotations and feedback | K07 | Add scoped comments, feedback and passage references. | Persistence, viewer offsets and visibility. | Feedback reaches intended participants within the classroom. | Pending |
| K09 | Rubrics and authorized exports | K08 | Add assessment rubrics and scoped export workflows. | Rubric scoring, permissions and export content. | Rubrics and exports respect assignment roles and privacy. | Pending |
| K10 | Institutional security and end-to-end testing | K09 | Review tenant boundaries and exercise institutional workflows and optional integration seams. | Tenant isolation, educator/student E2E and security regression tests. | Institutional workflows demonstrate enforced isolation and meet release quality gates. | Pending |
