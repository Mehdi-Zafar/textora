import process from 'node:process'
import { z } from 'zod'
import { changeAdminAccess } from './admin-access.js'
import { loadConfig } from './config.js'
import { connectDatabase } from './database.js'

const args = z.tuple([z.enum(['grant', 'revoke']), z.uuidv4()])

try {
  const [action, userId] = args.parse(process.argv.slice(2))
  const { databaseUrl } = loadConfig(process.env)
  if (!databaseUrl) throw new Error('Database configuration is required.')
  const database = connectDatabase(databaseUrl)
  try {
    const changed = await changeAdminAccess(
      database,
      userId,
      action === 'grant',
    )
    process.stdout.write(
      changed
        ? 'Administrator access updated.\n'
        : 'No administrator access change.\n',
    )
    if (!changed) process.exitCode = 1
  } finally {
    await database.$disconnect()
  }
} catch {
  process.stderr.write(
    'Administrator access could not be changed. Use grant or revoke with an account UUID and a migrated database.\n',
  )
  process.exitCode = 1
}
