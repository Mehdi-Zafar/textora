import process from 'node:process'
import { parseArgs } from 'node:util'
import { z } from 'zod'
import { loadConfig } from './config.js'
import { connectDatabase } from './database.js'
import { runMaintenance } from './maintenance.js'
import { LocalBlobStorage } from './storage.js'

const options = z.object({
  'dry-run': z.boolean().default(false),
  'remove-unknown-files': z
    .string()
    .regex(/^\d{1,9}$/)
    .transform(Number)
    .optional(),
})

try {
  const { values } = parseArgs({
    options: {
      'dry-run': { type: 'boolean' },
      'remove-unknown-files': { type: 'string' },
    },
  })
  const input = options.parse(values)
  const { databaseUrl, storageDir, retentionDays } = loadConfig(process.env)
  if (!databaseUrl || !storageDir)
    throw new Error('Database and storage configuration are required.')
  const database = connectDatabase(databaseUrl)
  try {
    const result = await runMaintenance(
      database,
      new LocalBlobStorage(storageDir),
      {
        retentionDays,
        dryRun: input['dry-run'],
        removeUnknownFiles: input['remove-unknown-files'],
      },
    )
    process.stdout.write(`${JSON.stringify(result, null, 2)}\n`)
    if (!result.complete) process.exitCode = 1
  } finally {
    await database.$disconnect()
  }
} catch {
  process.stderr.write(
    'Maintenance could not run. Use --dry-run or --remove-unknown-files=<reported count> with a migrated database and private storage.\n',
  )
  process.exitCode = 1
}
