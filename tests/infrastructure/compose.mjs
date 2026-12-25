import { execFileSync } from 'node:child_process'
import { randomBytes } from 'node:crypto'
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

export function disposableCredentials() {
  return {
    postgres: randomBytes(24).toString('base64url'),
    redis: randomBytes(24).toString('base64url'),
  }
}

export function testStack(project) {
  const credentials = disposableCredentials()
  const run = compose('infrastructure/compose.test.yml', project, {
    TEXTORA_TEST_POSTGRES_PASSWORD: credentials.postgres,
    TEXTORA_TEST_REDIS_PASSWORD: credentials.redis,
  })

  return {
    run,
    databaseUrl() {
      const address = run(['port', 'postgres', '5432'])
      if (!/^127\.0\.0\.1:\d+$/.test(address)) {
        throw new Error('Expected a disposable PostgreSQL port on loopback.')
      }
      const url = new URL(
        `postgresql://${address}/textora_test?connect_timeout=5`,
      )
      url.username = 'textora_test'
      url.password = credentials.postgres
      return url.href
    },
    redisUrl() {
      const address = run(['port', 'redis', '6379'])
      if (!/^127\.0\.0\.1:\d+$/.test(address)) {
        throw new Error('Expected a disposable Redis port on loopback.')
      }
      const url = new URL(`redis://${address}/0`)
      url.password = credentials.redis
      return url.href
    },
  }
}
