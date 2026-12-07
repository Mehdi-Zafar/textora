import { spawnSync } from 'node:child_process'
import { randomBytes } from 'node:crypto'
import { mkdtempSync, realpathSync, rmSync } from 'node:fs'
import { createRequire } from 'node:module'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import process from 'node:process'
import { compose, testDatabaseUrl } from '../infrastructure/compose.mjs'
import { deployMigrations } from '../infrastructure/migrate.mjs'

const require = createRequire(import.meta.url)
const cli = require.resolve('@playwright/test/cli')
const project = `textora-e2e-${randomBytes(6).toString('hex')}`
const run = compose('infrastructure/compose.test.yml', project)
const storage = mkdtempSync(
  join(realpathSync(tmpdir()), 'textora-e2e-documents-'),
)

try {
  run(['up', '--detach', '--wait', '--wait-timeout', '120', 'postgres'])
  const databaseUrl = testDatabaseUrl(run)
  deployMigrations(databaseUrl)
  const result = spawnSync(
    process.execPath,
    [cli, 'test', ...process.argv.slice(2)],
    {
      env: {
        ...process.env,
        TEXTORA_E2E_DATABASE_URL: databaseUrl,
        TEXTORA_E2E_STORAGE: storage,
        TEXTORA_E2E_ANALYSIS_TOKEN: randomBytes(32).toString('base64url'),
      },
      stdio: 'inherit',
    },
  )
  if (result.error) throw result.error
  process.exitCode = result.status ?? 1
} finally {
  try {
    run(['down', '--volumes'])
  } finally {
    rmSync(storage, { recursive: true, force: true })
  }
}
