import { execFileSync } from 'node:child_process'
import { createRequire } from 'node:module'
import { dirname, join } from 'node:path'
import process from 'node:process'
import { fileURLToPath, URL } from 'node:url'

const workspace = new URL('../../apps/api/', import.meta.url)
const require = createRequire(new URL('package.json', workspace))
const prismaPackage = require.resolve('prisma/package.json')
const prismaCli = join(
  dirname(prismaPackage),
  require(prismaPackage).bin.prisma,
)

export function deployMigrations(databaseUrl) {
  execFileSync(process.execPath, [prismaCli, 'migrate', 'deploy'], {
    cwd: fileURLToPath(workspace),
    env: { ...process.env, DATABASE_URL: databaseUrl },
    stdio: 'inherit',
    timeout: 120_000,
  })
}
