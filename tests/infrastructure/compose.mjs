import { execFileSync } from 'node:child_process'
import process from 'node:process'
import { fileURLToPath, URL } from 'node:url'

const root = fileURLToPath(new URL('../../', import.meta.url))

export function compose(file, project, environment = {}) {
  const options = [
    'compose',
    '-f',
    file,
    '--env-file',
    '.env.example',
    '-p',
    project,
  ]
  return (args, input) =>
    execFileSync('docker', [...options, ...args], {
      cwd: root,
      env: { ...process.env, ...environment },
      encoding: 'utf8',
      input,
      timeout: 240_000,
    }).trim()
}

export function testDatabaseUrl(run) {
  const address = run(['port', 'postgres', '5432'])
  if (!/^127\.0\.0\.1:\d+$/.test(address)) {
    throw new Error('Expected a disposable PostgreSQL port on loopback.')
  }
  return `postgresql://textora_test:textora_test_db@${address}/textora_test?connect_timeout=5`
}
