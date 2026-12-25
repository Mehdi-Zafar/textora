# Testing

## Foundation checks

After installing from both lockfiles, run these commands from the repository root. [Tooling setup](DEPLOYMENT.md#local-tooling-setup)

```sh
npm run check
npm run check:python
```

`npm run check` runs ESLint, Prettier, TypeScript checks, workspace smoke tests, and the Express and frontend suites. `npm run check:python` runs Ruff and pytest. Pytest discovers the root feasibility checks and the analysis service tests through [pytest.ini](../pytest.ini). Use `npm run format` to apply Prettier to the supported workspace files.

The standalone feasibility suite remains available through `python -B -m unittest discover -s tests -p test_a01_feasibility.py -v` with Python 3.13 and Node.js on PATH. It covers documentation links, milestone dependencies, and the UTF-16 offset contract between Python and JavaScript. [Project status](../PROJECT_STATUS.md)

## HTTP service checks

From the root, `npm run test --workspace @textora/api` builds the Express API and runs Supertest against it. `npm run test:python` exercises FastAPI over ASGI and runs the root feasibility tests. The [shared contract fixture](../tests/fixtures/service-contract.json) covers health and error payloads. The suites also cover configuration, request IDs, and omission of raw error and request details. [Startup commands](DEPLOYMENT.md#run-the-http-services)

## Infrastructure checks

```sh
npm run test:infrastructure:config
npm run test:infrastructure
```

The first command validates the resolved Compose definitions using the Docker Compose CLI. The second requires a running Linux Docker engine and access to the pinned images on the first run. It checks service health, all four dynamically assigned loopback ports, the pgvector cosine distance operator, Redis authentication and settings, and separation of actual database and Redis state. The runner uses its own Compose project names and removes their containers and volumes after each run. [Local infrastructure](DEPLOYMENT.md#local-infrastructure)

The infrastructure suite also deploys the Prisma migrations twice in the disposable database and verifies account-table readiness, registration, credential checks, session rotation, expiry, logout, account-scoped revocation, write-origin enforcement, and rate limits. Document tests use that database and a temporary local storage directory to check authorization, version relationships, publication, corruption detection, deletion, and deletion retries. The fast API suite covers local filesystem paths, links, permissions where applicable, and byte limits. The tests use their own database credentials and private storage.

Phase B checks multipart validation, search pagination, ownership of previews and renames, and snapshot deletion. Python fixtures exercise BOM handling, DOCX paragraph and heading extraction, PDF pages and encryption, parsing limits, the token-authenticated extraction endpoint, and JavaScript round-trips of UTF-16 ranges.

C01 uses the same disposable PostgreSQL suite to check source, passage, and provenance isolation across two owners. It exercises concurrent duplicates, distinct provenance and profiles, UTF-16 boundaries, batched insertion, cursor pagination, foreign keys, and cascading deletes.

C02 checks explicit source import, repeated file and text input, lexical lookup, cross-account isolation, rebuilds, and recovery of an unindexed source. The Chromium suite also imports a DOCX through the real analyzer and retrieves the matching passage range through the public API.

C04 checks maximal extension up to mismatches and input boundaries, repeated phrases at distinct alignments, removal of redundant seeds, and output truncation after extension. JavaScript round-trips the original UTF-16 slices across normalization and line breaks. The end-to-end suite uses the real analyzer and PostgreSQL to verify extended source evidence, same-origin authorization, and cross-account denial through the public endpoint.

C05 checks substitutions, insertions, deletions, small word reorders, alignment replay, reverse search near a passage boundary, and unrelated text. The fixtures verify that unchanged runs leave room for edited candidates and that candidate and output limits are reported independently. Chromium checks both original UTF-16 excerpts for an edited private-source passage and verifies the endpoint's session, origin, and ownership checks. [Near-exact matching architecture](ARCHITECTURE.md#near-exact-matching)

C06 uses the score oracle for exact precedence, multi-source overlap, minimum length, gaps, UTF-16 exclusion boundaries, and the distinction between zero similarity and unavailable scoring. C08–C10 use disposable PostgreSQL and Redis to verify durable queue dispatch, duplicate delivery, stale lease recovery, retries, cancellation during an analyzer call, partial coverage, and report retrieval and deletion. Chromium runs the real worker and analyzer for the upload-to-report API workflow with two sources. [Analysis jobs and reports](ARCHITECTURE.md#local-analysis-jobs-and-reports)

D01–D03 cover mixed reference selection, invalid settings, queue rejection, recorded progress, cancellation, retry races, zero scores and unavailable coverage. The database checks cover reference-version ownership, history isolation, report overview projection, filtering by a reference version, and deletion of reports that used a removed reference. Chromium opens analysis creation from a private document at 320 px, selects an owned document and indexed source, queues the job, and opens and reloads its report. [Analysis jobs and reports](ARCHITECTURE.md#local-analysis-jobs-and-reports)

D04 tests rendering from the report's submitted version, overlap, supplementary and combining characters, literal markup, part boundaries, keyboard focus, and retry and empty states. The database suite checks the range response and denies reads before report publication and from unauthorized sessions. The Chromium workflow reviews saved exact and near-exact passages at 320 px and checks range endpoint isolation. [Analysis jobs and reports](ARCHITECTURE.md#local-analysis-jobs-and-reports)

D05 tests source selection, match-to-source navigation, missing provenance, truncated and unavailable coverage, and source details when the submitted text is unavailable. The database suite verifies per-source word counts, saved ranges, and authorization. Chromium checks provenance for both an imported source and a document version, switches source highlights, and verifies that overlapping source word counts leave the overall match count accurate. [Analysis jobs and reports](ARCHITECTURE.md#local-analysis-jobs-and-reports)

D06 tests single-match retrieval and access isolation, occurrence changes, comparison recovery, truncation labels, and links to authorized sources. The matcher tests replay original ranges for substitutions, insertions, deletions, and alignment groups. Chromium compares original Unicode passages on a narrow screen and checks saved differences and citation context from document snapshots. [Analysis jobs and reports](ARCHITECTURE.md#local-analysis-jobs-and-reports)

D07 tests score and highlight agreement with overlapping matches, partially excluded passages, and near-exact gaps. The API suite checks exclusion scope, origin enforcement, and preservation of the saved report. The browser tests apply and reset filters, update source contributions, and keep the active view visible when a filter request fails. [Analysis jobs and reports](ARCHITECTURE.md#local-analysis-jobs-and-reports)

D08 tests same-report PDF reproducibility, file headers, filter authorization, and origin enforcement. Chromium downloads the filtered report and uses the locked pypdf dependency to check original Unicode passages, filtered source evidence, applied settings, and searched coverage. The browser changes a draft setting before downloading to verify that the file uses the applied view. [Analysis jobs and reports](ARCHITECTURE.md#local-analysis-jobs-and-reports)

```sh
npm run benchmark:similarity -- --output test-results/similarity.json
```

The benchmark uses original text fixtures with frozen gold ranges and a separate generated CPU workload. It defaults to 30 warm jobs. Pass `--runs 0` for the deterministic quality and offset gate alone. [Benchmark results](EVALUATION.md#c07-local-benchmark)

## Discovery provider checks

E06–E09 add public destination, response cap, timeout and redirect checks, plus a connected PostgreSQL fixture driven through authenticated job and report routes and the actual Python extraction and matching workers. Run `npm run test:infrastructure` with Docker and the pinned `uv` Python environment available. The connected fixture covers licensing, freshness and reuse, DOI/URL/text deduplication, provider cooldown, cancellation and cross-account access.

Run `npm run benchmark:connected -- --live` to opt into Europe PMC search and PMC XML requests using the [frozen public manifest](../tests/fixtures/similarity/connected-live.json). The command writes its stage outcomes, timings and digests to `test-results/connected-live.json` and returns a failure status when the live gates are unmet. CI uses deterministic fixtures. [Evaluation procedure](EVALUATION.md#e09-connected-benchmark)

`npm run test --workspace @textora/api` exercises the discovery contract and Crossref adapter with deterministic responses. Coverage includes disabled settings, provider-scoped consent and revocation, deadlines, concurrent budget accounting, normalized DOI and evidence, missing metadata, 404, rate limiting and cooldown, transport failures, and oversized responses. The fixtures exercise the real request construction with an injected transport. Live provider coverage is measured in the opt-in E09 gate.

The same API suite exercises OpenAlex's consent and flags, keyword request, credential placement, normalized candidates, pricing and free balance checks, rate limiting, and charge reconciliation. `npm run test:infrastructure` verifies that independent PostgreSQL clients share the quota and pacing window, including interruption, reset, and stale settlement.

E04 adds Europe PMC metadata and retrieval fixtures to the API suite. They cover consent, bounded queries, unavailable articles, malformed records, an unexpected article identifier, incompatible licenses, cancellation, and the disabled live registry. The Python suite parses the synthetic JATS fixture through the authenticated extraction endpoint and checks article rights, body text, and UTF-16 offsets. [JATS fixture](../tests/fixtures/documents/europe-pmc-article.xml)

E05 adds SearXNG fixtures for origin validation, consent, request and candidate budgets, JSON restrictions, malformed and oversized replies, provider cooldown, cancellation, and upstream coverage. A loopback HTTP fixture also verifies form encoding through the normal discovery runtime.

## Frontend checks

Run `npm run test --workspace @textora/web` for the Vitest and React Testing Library suite. It covers the shell, theme, and API recovery using deterministic responses at the fetch boundary. Authentication checks cover form validation, submit feedback, incorrect credentials, throttling, session updates, and sign-out recovery.

Run `npm run test:e2e` with Chromium, uv, locked Python dependencies, and Linux Docker Engine available. The runner provisions PostgreSQL and private storage, deploys migrations, and starts its own API, Vite preview, and Python analyzer on loopback ports 4301, 4317, and 4320. The document workflow exercises all formats, validation, preview, search, rename, download, deletion, mobile layout, and access from another account. Use `npx --no-install playwright test shell.spec.ts` to run the three shell checks without Docker or Python. [Playwright configuration](../playwright.config.ts)

D09 runs the complete local workflow in Chromium at 1440 px with a TXT upload in dark mode and at 320 px with pasted text in light mode. Each workflow selects an owned reference, waits for the real worker, reviews original passages and an aligned word substitution, and downloads an exact-only PDF. The tests use keyboard activation and focus assertions, check the comparison layout, and scan the upload, analysis, and report views with axe's WCAG 2.2 A and AA rule tags. They also check unauthenticated and cross-account access, report and export removal after deletion, and that the workflow only requests the test origin. These checks cover the tested views and interactions. [Playwright accessibility testing](https://playwright.dev/docs/accessibility-testing)

The runner seeds short-lived D09 sessions in the disposable test database so the two workflows fit within the shared credential rate limit. The API validates those sessions normally, and the authentication suite exercises registration and sign-in through the browser.

```sh
npm run test:e2e -- --grep D09
```

## Continuous integration

After installing project dependencies and starting Docker Engine, install the browser once and run the complete gate from the repository root.

```sh
npx --no-install playwright install --only-shell chromium
npm run check:ci
```

On a fresh Ubuntu runner, add `--with-deps` to the browser install command. The gate runs the fast checks, builds the implemented workspaces, runs Ruff and pytest, verifies disposable PostgreSQL and Redis services, and exercises the browser. GitHub Actions runs it for pull requests and pushes to `main` or `master`. The workflow uploads JUnit reports and browser failure screenshots and traces when available. [Workflow](../.github/workflows/ci.yml)

## Embedding feasibility checks

The default quality gate verifies artifact pinning and rejects modified or truncated bytes with a small local fixture. To reproduce F01, download the exact revision of each artifact in the [model manifest](../services/analysis/textora_analysis/embedding_models.json) to an ignored directory. Use the named local filenames. The three profiles share one MiniLM tokenizer, and their files total about 248 MB. The benchmark verifies size and SHA-256 before loading any tokenizer or weights. [MiniLM model files](https://huggingface.co/sentence-transformers/all-MiniLM-L6-v2/tree/1110a243fdf4706b3f48f1d95db1a4f5529b4d41) · [BGE model files](https://huggingface.co/BAAI/bge-small-en-v1.5/tree/5c38ec7c405ec4b44b94cc5a9bb96e735b38267a)

Download setup on PowerShell from the repository root.

```powershell
$artifacts = 'test-results/f01-models'
$manifest = Get-Content services/analysis/textora_analysis/embedding_models.json -Raw | ConvertFrom-Json
New-Item -ItemType Directory -Force -Path $artifacts | Out-Null
$downloaded = @{}
foreach ($model in $manifest.models) {
    foreach ($file in @($model.weights, $model.tokenizer)) {
        if ($downloaded.ContainsKey($file.filename)) { continue }
        $url = "https://huggingface.co/$($model.repository)/resolve/$($model.revision)/$($file.path)"
        $destination = Join-Path $artifacts $file.filename
        curl.exe --fail --silent --show-error --location --max-time 120 --max-filesize $file.bytes --output $destination $url
        if ($LASTEXITCODE -ne 0) { throw "Could not download $($file.filename)" }
        $downloaded[$file.filename] = $true
    }
}
```

Load the optional locked packages and run the benchmark with local artifacts.

```sh
uv sync --locked --project services/analysis --group embeddings
uv run --offline --locked --group embeddings --project services/analysis python services/analysis/benchmark_embeddings.py --artifacts test-results/f01-models
```

The command writes `test-results/embeddings.json`. To run the model-backed tests, set `TEXTORA_EMBEDDING_TEST_ARTIFACTS` to the absolute artifact directory. Run `uv run --offline --locked --group embeddings --project services/analysis pytest services/analysis/tests/test_embeddings.py`. The tests verify CPU-only normalized vectors, reproducibility after a fresh model load, and input and token limits. [Evaluation protocol](EVALUATION.md#f01-cpu-embedding-feasibility)

## Semantic indexing and held-out evaluation

The standard gate exercises private indexing and exact pgvector cosine ranking with deterministic vectors in disposable PostgreSQL. It verifies scope across two accounts, source selection, versioned replacement, deletion, top-k and threshold bounds, report authorization, and score invariance. The browser component test drives an enabled fixture. The deployment stays locked to the measured F05 policy. Run the optional real-model Python tests with the model directory configured as in F01.

To reproduce F05, download the [pinned PAWS-Wiki test parquet](https://huggingface.co/datasets/google-research-datasets/paws/blob/161ece9501cf0a11f3e48bd356eaa82de46d6a09/labeled_final/test-00000-of-00001.parquet) to `test-results/paws-wiki-test.parquet`. The script checks its SHA-256 against the pinned file before loading it. Use the pretrained weights prepared for F01 and the separately pinned parquet reader.

```sh
uv run --locked --group embeddings --project services/analysis --with pyarrow==22.0.0 python services/analysis/benchmark_semantic.py --dataset test-results/paws-wiki-test.parquet --artifacts test-results/f01-models --output test-results/semantic-results.json
```

Add `--offline` after preparing the optional dependencies and data. The evaluator writes the metrics and gate result even when quality misses the thresholds. [Evaluation results](EVALUATION.md#f05-held-out-semantic-evaluation)

## Citation extraction and linking

G01 fixtures cover compact IEEE numbers and ranges, APA narrative and grouped parenthetical citations, wrapped markers and bibliography entries, blank paragraph boundaries, malformed entries, missing sections, an appendix boundary, CRLF, combining accents, and UTF-16 offsets after an emoji. They check that a group over the target limit retains its first 32 targets and reports partial extraction. DOCX and PDF fixtures use their normal extractors. The API checks both stored extraction profiles. The PostgreSQL report fixture verifies a wrapped citation’s original range, authenticated version scope, independent pagination, and the unavailable state for snapshots without structured citations. Run the focused Python checks with `uv run --locked --project services/analysis pytest services/analysis/tests/test_citations.py services/analysis/tests/test_extraction.py`. [Citation extraction architecture](ARCHITECTURE.md#structured-citation-extraction)

G02 tests mapping for IEEE and APA, duplicate keys, ambiguity, suffixes, Unicode names, unused references, incomplete extraction, and bounded details for large intervals. The authenticated PostgreSQL fixture checks cross-account denial and slices a linked reference from the saved original text. Run `npm run test --workspace @textora/api` for the linking unit tests and `npm run test:infrastructure` for the report fixture. [Citation linking architecture](ARCHITECTURE.md#citation-linking)

G03 exercises the Crossref adapter with deterministic work metadata, 404, 429, and 503 responses. The tests check verified, mismatch, unresolved, and unavailable states, as well as author order, sparse records, ambiguous DOI text, and resolver handling. The PostgreSQL report fixture checks preview without egress, explicit DOI consent, same-origin authorization, owner isolation, repeat reads, and deletion of retained evidence. [Reference verification](ARCHITECTURE.md#reference-verification)

G04 and G07 verify report interactions in React and Chromium, including original UTF-16 passage focus, later text parts, empty and unavailable states, retry, grouped feedback, exact DOI consent, and provider evidence. Chromium uses a real upload and worker-generated report at 320 px, checks keyboard navigation and tagged axe rules, and verifies cross-account denial. G05 and G06 fixtures check known Flesch scores, repetition and structure, supported grammar and spelling rules, empty and unsupported language input, Unicode offsets, and limit reporting. The PostgreSQL suite exercises the persisted writing snapshot and verifies legacy versions return unavailable. [Writing analysis](ARCHITECTURE.md#writing-analysis)

## AI assessment feasibility checks

For H01, prepare the existing optional `embeddings` dependency group. Download only the tokenizer and ONNX files listed in the manifest into `test-results/h01-models`. Use each repository and revision’s `/resolve/{revision}/{path}` URL and save under the listed `filename`. The benchmark checks byte size and SHA-256 before loading. Each candidate runs in a fresh bounded CPU process with a network-denying audit hook. The two token-budget workloads use the original probe in the manifest. [Artifact pins](../tests/fixtures/ai-assessment/h01-models.json)

```sh
uv sync --locked --project services/analysis --group embeddings
uv run --offline --locked --group embeddings --project services/analysis python services/analysis/benchmark_ai_assessment.py --artifacts test-results/h01-models --runs 30
```

The benchmark writes `test-results/h01-classifiers.json`. Set `TEXTORA_H01_TEST_ARTIFACTS` to the absolute artifact directory to run both real candidate loading tests with `uv run --offline --locked --group embeddings --project services/analysis pytest services/analysis/tests/test_ai_assessment_benchmark.py`. The default tests exercise digest rejection, token-boundary probes, and the recorded run without model assets. [H01 measurements](EVALUATION.md#h01-cpu-model-feasibility)

The same artifact directory opts in to the H02/H03 authenticated worker smoke test in `services/analysis/tests/test_assessment.py`. The default suites cover invalid input, original UTF-16 offsets, excluded structure, language and short-text abstention, truncation, and guarded report access. Browser tests exercise all four presentation states and confirm the shipped report shows unavailable. Run the local H04 status command to reproduce the blocked receipt. [H04 status](EVALUATION.md#h04-evaluation-status)

```sh
uv run --offline --locked --project services/analysis python services/analysis/evaluate_ai_assessment.py status
```

For a reviewed cohort, run `calibration --artifacts DIR --corpus FILE --corpus-sha256 SHA --output PLAN` and freeze its output with the independent evaluator. Run `holdout` with the equivalent holdout corpus options, `--plan PLAN`, and `--plan-sha256 SHA`. The evaluator checks the pinned files and calibration plan before processing holdout cases. Choose `--candidate fakespot-base-int8` for the separate baseline. A passing evaluation is an evidence artifact for release review. [Locked protocol](EVALUATION.md#locked-h04-evaluation-protocol)

The JSON cohort contains `protocol: h04-v1`, `split`, `seed: 20261220`, `review`, and `cases`. `review` names an opaque `receipt` and records completed `rights`, `grouping`, `nearDuplicates`, and `upstreamOverlap` reviews. Each case contains opaque `id` and connected `group`, `label`, `domain`, `background`, `text`, `textSha256` over UTF-8, `excludedRanges`, and `provenance` with an opaque `rightsReceipt`, `originReceipt`, and reviewed `basis`. Human cases require `writer` and `consented-draft-history`. Generated cases require `promptFamily`, `generatorFamily`, and `local-generation-log`. Include `sourceArticle` and the other group identifiers wherever they apply. Mixed cases require `adjudicated-edit-history`, `secondReview: true`, and adjudicated `origins` and independent `reviewerOrigins` with half-open UTF-16 ranges and labels. Include `short-text` and `unsupported-language` controls. Keep the actual consent and review records in the evaluation custodian’s private storage. [Corpus policy](DATA_SOURCES.md#ai-assessment-evaluation-corpora)

## Dashboard analytics

Run `npm run test:infrastructure` to verify counts and ordering against PostgreSQL, including records with foreign or removed inputs, unpublished documents, bounded history, and empty workspaces. Run `npm run test --workspace @textora/web` for rendering, score and coverage labels, and owner mismatch recovery.

The Chromium workflows check that a protected dashboard link returns after sign-in and renders an empty workspace. At 320 px they verify saved report coverage, links and activity, workspace isolation, overflow, and tagged axe rules. Run `npm run test:e2e` to exercise the API and worker behind these workflows.

## Workspace organization, batches, and analysis history

Run `npm run test:infrastructure` for the PostgreSQL checks covering folder and tag ownership, sorting and cursor boundaries, multipart limits and partial success, batch replay and the shared account quota, and saved configuration scope. Run `npm run test:e2e` for the Chromium workflow that assigns labels to a batched upload, follows the batch through worker completion, runs another analysis with edited settings, and opens the earlier report at 320 px.

## Document versioning

Run `npm run test --workspace @textora/api` for the bounded line diff checks, including exact Unicode reconstruction and a change beyond the preview. The infrastructure suite verifies scoped version reads and uploads, old originals, paging, concurrent numbering, cleanup after failed publication, and saved result authorization. The Chromium workflow checks a real version upload, compares two saved reports at 320 px, and starts analysis from an older version's history. [Versioning architecture](ARCHITECTURE.md#document-versioning-and-comparison)

## Report exports, private links, and account controls

The API unit suite verifies export ranges, quotation of spreadsheet cells, HTML escaping, source rights, and evidence exclusions. Run `npm run test:infrastructure` for filter parity, attachment authorization, grant expiry and revocation, owner-specific notifications, recovery replay, session revocation, workspace export, and interrupted deletion with real PostgreSQL and local blobs. Run `npm run test:e2e` for mobile report export and sharing, the anonymous recipient view, and the account settings, recovery, download, and deletion workflow. [Report architecture](ARCHITECTURE.md#report-exports-and-private-links) · [Account architecture](ARCHITECTURE.md#account-settings-and-data-control)

## Coverage by layer

| Layer | Tools | First critical checks |
| --- | --- | --- |
| TypeScript unit and component | Vitest and React Testing Library | Forms, accessible control names, loading and failure states, report filters, authorization helpers, stable scoring and job transitions. |
| API integration | Supertest with isolated PostgreSQL and Redis test state | Authentication, authorization, genuine storage and database operations, job creation and status, private file handling, and report exports. |
| Python analysis | Pytest, pytest-cov, and Hypothesis where useful | TXT/DOCX/PDF extraction, Unicode and offset mapping, lexical matching, citation extraction, property tests for range union and token boundaries, and malformed and empty inputs. |
| Browser workflows | Playwright | Desktop and mobile upload-to-report, matching passage navigation, report filtering and export, unauthorized access, and document deletion. Start with Chromium and add browser engines as practical. Keep traces and screenshots on failure. |
| Provider contracts | Fixture-based adapter tests and opt-in live checks | Metadata normalization, limits, unavailable and partial responses, permitted retrieval, verified evidence, and deterministic coverage recording. Default CI uses fixtures and opt-in live jobs consume their real provider allowances. |
| Evaluation | Versioned benchmark scripts and licensed fixtures | Matching and discovery measured separately, end-to-end evidence, semantic relevance, accuracy and false positives for AI assessment, runtime, and memory. [Evaluation](EVALUATION.md) |

Use original or appropriately licensed test inputs. Verify ownership and deletion with multiple test accounts. Check accessible navigation, focus, viewer controls, and mobile layout before release. Require at least 80% line coverage for core similarity and security-critical modules and aim for 75% or more across implemented application logic. Consider assertions, edge cases, and genuine integration behavior when reviewing coverage.

## Administration health

Run `npm run test:infrastructure` for role grant and revocation, private response boundaries, provider observations, stale heartbeat handling, and authorization rechecks after slow probes. The PostgreSQL fixture also checks anonymous and regular user denials and rejects role fields during registration. Run `npm run test:e2e` to exercise the administration page at 320 px with a live worker and seeded operator privileges. [Administration architecture](ARCHITECTURE.md#administration-health)

## Storage limits, cleanup, and retention

Run `npm run test:infrastructure` for account limits at and over each boundary, six concurrent writes held at the account lock, source reuse and deletion, cleanup of work interrupted at each stage, and a storage failure followed by a successful run. The suite also checks that active uploads and unknown files are kept, that retention is off by default and respects its age boundary, and that the operator command's dry run changes nothing. The API unit suite checks configuration defaults and unsafe values.

The frontend suite covers usage, reached limits, the retention notice, and cleanup states. Run `npm run test:e2e` for usage on a new account, limit messages at 320 px with tagged accessibility rules, and the result of a real worker cleanup in **Administration**. The browser limit messages use substituted responses. [Cleanup and retention](ARCHITECTURE.md#cleanup-and-retention)

## Security regression suite

The suite reads the operations from [the API contract](../apps/api/openapi.json) and mounts the same routes as the server, so a new endpoint is covered once it is documented. An undocumented route fails the suite.

- `npm run test --workspace @textora/api` checks every private operation without a session, every write with a missing or foreign origin, the browser headers on successful and failed responses, and a hostile phrase check. The first two confirm that no private data was read or changed.
- `npm run test:infrastructure` gives two accounts one record of every private kind in PostgreSQL. The second account requests each record of the first through every endpoint. It must receive the same answer as for a record that does not exist, and the first account's rows must stay unchanged. The suite also tries mismatched parent records and private identifiers in request bodies.
- `npm run test:python` starts parser processes that try to change files, start programs, and open connections.
- `npm run test:e2e` checks that the built page works under its content policy and that the browser refuses an injected script.

Run `npm run audit:dependencies` before a release. It needs network access to the npm and Python advisory services, so it is separate from the deterministic gate. [Review findings](SECURITY.md#j03-security-review)

## Accessibility audit

`tests/e2e/accessibility.spec.ts` opens 20 page states with real documents, a completed analysis, and visible form errors. Each state is checked at 1440 and 320 pixels with axe in both themes, field border contrast, page overflow, wider text spacing, and focus visibility at every tab stop in both directions. A separate walkthrough uses only the keyboard for its main actions and checks where focus lands after each one. The three tests use their own seeded accounts and run side by side.

The other browser workflows share the same axe rules through `tests/e2e/workflow.ts`. The frontend suite covers focus return for busy buttons and page controls.

```sh
npm run test:e2e -- accessibility.spec.ts
```

[Targets and findings](ACCESSIBILITY.md)

## Root commands introduced progressively

| Command | Intended function |
| --- | --- |
| `npm run lint`, `npm run format:check`, `npm run typecheck` | JavaScript and TypeScript linting, formatting checks, and TypeScript preset checks. |
| `npm run test` | Workspace smoke tests and the Express and frontend suites. |
| `npm run test:infrastructure:config`, `npm run test:infrastructure` | Compose configuration checks and live PostgreSQL and Redis smoke tests. |
| `npm run build` | Builds workspaces with a build command. |
| `npm run test:unit` | Frontend and workspace tests. |
| `npm run test:integration` | Express integration and disposable Compose tests. |
| `npm run test:e2e` | Browser workflows against a locally running test application. |
| `npm run test:python` | Python feasibility and analysis service tests. |
| `npm run test:coverage` | Planned coverage command for implemented product logic. |
| `npm run benchmark` | Opt-in evaluation with explicit corpus, revision, and environment outputs. |
| `npm run check` | Fast deterministic local quality gates. |
| `npm run check:ci` | Complete gate with builds, Python, Compose, and Chromium. |

Record command outputs during the milestone that introduces each script. Integration and browser suites require the configured test services. External providers and trained models require explicit opt-in configurations. Record missing prerequisites as unverified in the milestone report.
