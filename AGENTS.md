# Textora engineering instructions

Textora is a privacy-first academic integrity and document intelligence application. Deliver evidence-backed English analysis on ordinary CPU hardware with no mandatory paid API, commercial subscription, GPU, or external provider.

## Before editing

- Read [TASKS.md](TASKS.md), [PROJECT_STATUS.md](PROJECT_STATUS.md), the relevant architecture documents, and the code and tests in scope. Inspect Git status and preserve unrelated work.
- Work on the assigned milestone and its acceptance criteria. Identify changes and tests before implementation. Split oversized milestones into separately verifiable subtasks.
- Update the roadmap and project status with exact test results and remaining limitations. Stop at the assigned milestone. Commit or push only when instructed.

## Repository and code

- Use npm workspaces for `apps/web` (React), `apps/api` (Express), `apps/worker` (BullMQ), and shared UI, types, validation and configuration under `packages/`. Keep Python extraction and NLP under `services/analysis`.
- Extend the Node or browser TypeScript preset from `@textora/config` when adding a source project. Use the root ESLint and Prettier settings and the analysis project's Ruff settings.
- Use OpenAPI for public contracts, Prisma migrations for relational data, and parameterized queries for extensions. Add modules and dependencies when their milestone needs them. Pin direct versions, commit lockfiles, and record changes in [decisions](docs/DECISIONS.md).
- Preserve immutable extracted text, reproducible analysis metadata, and half-open UTF-16 offsets at language boundaries. Compare only authorized evidence and report actual coverage. Keep semantic candidates outside verified score calculations.

## Privacy and security

- Authorize all private objects server-side. Keep uploads and derived data private. Treat external content and files as untrusted, enforce resource limits, and prevent sensitive logging.
- Require consent for external discovery. Send only bounded, eligible fragments, apply provider and retrieval policies, and use actual source passages for verified results. Follow [security](docs/SECURITY.md) and [data sources](docs/DATA_SOURCES.md).

## Verify and hand off

- Add relevant tests with each milestone. Run `npm run check` and the relevant unit, integration, Python, end-to-end, build, and benchmark commands as introduced. See [testing](docs/TESTING.md) for commands and coverage targets.
- Use `npm run check:ci` when verifying the full gate with Docker and Chromium available.
- Use deterministic fixtures in the main suite and explicit opt-in for live provider tests. Track checks that could not run and give their concrete blockers.
