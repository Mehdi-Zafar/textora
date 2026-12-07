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

## Frontend checks

Run `npm run test --workspace @textora/web` for the Vitest and React Testing Library suite. It covers the shell, theme, and API recovery using deterministic responses at the fetch boundary. Authentication checks cover form validation, submit feedback, incorrect credentials, throttling, session updates, and sign-out recovery.

Run `npm run test:e2e` with Chromium, uv, locked Python dependencies, and Linux Docker Engine available. The runner provisions PostgreSQL and private storage, deploys migrations, and starts its own API, Vite preview, and Python analyzer on loopback ports 4301, 4317, and 4320. The document workflow exercises all formats, validation, preview, search, rename, download, deletion, mobile layout, and access from another account. Use `npx --no-install playwright test shell.spec.ts` to run the three shell checks without Docker or Python. [Playwright configuration](../playwright.config.ts)

## Continuous integration

After installing project dependencies and starting Docker Engine, install the browser once and run the complete gate from the repository root.

```sh
npx --no-install playwright install --only-shell chromium
npm run check:ci
```

On a fresh Ubuntu runner, add `--with-deps` to the browser install command. The gate runs the fast checks, builds the implemented workspaces, runs Ruff and pytest, verifies disposable PostgreSQL and Redis services, and exercises the browser. GitHub Actions runs it for pull requests and pushes to `main` or `master`. The workflow uploads JUnit reports and browser failure screenshots and traces when available. [Workflow](../.github/workflows/ci.yml)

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
