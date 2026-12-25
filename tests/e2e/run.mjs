import { spawnSync } from 'node:child_process'
import { randomBytes } from 'node:crypto'
import { mkdtempSync, realpathSync, rmSync } from 'node:fs'
import { createRequire } from 'node:module'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import process from 'node:process'
import { changeAdminAccess } from '../../apps/api/dist/admin-access.js'
import { connectDatabase } from '../../apps/api/dist/database.js'
import { sha256 } from '../../apps/api/dist/hash.js'
import { testStack } from '../infrastructure/compose.mjs'
import { deployMigrations } from '../infrastructure/migrate.mjs'

const require = createRequire(import.meta.url)
const cli = require.resolve('@playwright/test/cli')
const project = `textora-e2e-${randomBytes(6).toString('hex')}`
const { run, databaseUrl: getDatabaseUrl, redisUrl } = testStack(project)
const storage = mkdtempSync(
  join(realpathSync(tmpdir()), 'textora-e2e-documents-'),
)

async function seedWorkflowSessions(databaseUrl) {
  const database = connectDatabase(databaseUrl)
  const sessions = {}
  try {
    for (const account of [
      'desktop',
      'mobile',
      'visitor',
      'mixed-owner',
      'mixed-visitor',
      'administrator',
      'accessibility-1440',
      'accessibility-320',
      'accessibility-keyboard',
    ]) {
      const token = randomBytes(32).toString('base64url')
      const user = await database.user.create({
        data: {
          email: `core-${account}@example.test`,
          passwordHash: 'test-session-only',
          sessions: {
            create: {
              tokenHash: sha256(token),
              expiresAt: new Date(Date.now() + 60 * 60 * 1000),
            },
          },
        },
      })
      if (account === 'administrator')
        await changeAdminAccess(database, user.id, true)
      sessions[account] = token
    }
    return sessions
  } finally {
    await database.$disconnect()
  }
}

try {
  run([
    'up',
    '--detach',
    '--wait',
    '--wait-timeout',
    '120',
    'postgres',
    'redis',
  ])
  const databaseUrl = getDatabaseUrl()
  deployMigrations(databaseUrl)
  const sessions = await seedWorkflowSessions(databaseUrl)
  const result = spawnSync(
    process.execPath,
    [cli, 'test', ...process.argv.slice(2)],
    {
      env: {
        ...process.env,
        TEXTORA_E2E_DATABASE_URL: databaseUrl,
        TEXTORA_E2E_REDIS_URL: redisUrl(),
        TEXTORA_E2E_STORAGE: storage,
        TEXTORA_E2E_ANALYSIS_TOKEN: randomBytes(32).toString('base64url'),
        TEXTORA_E2E_WORKFLOW_SESSIONS: JSON.stringify(sessions),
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
