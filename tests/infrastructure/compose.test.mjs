import assert from 'node:assert/strict'
import { randomBytes } from 'node:crypto'
import { once } from 'node:events'
import { createConnection } from 'node:net'
import test from 'node:test'
import { compose, disposableCredentials, testStack } from './compose.mjs'

const developmentFile = 'docker-compose.yml'
const developmentCredentials = disposableCredentials()
const developmentEnvironment = {
  POSTGRES_USER: 'textora_dev_check',
  POSTGRES_DB: 'textora_dev_check',
  POSTGRES_PASSWORD: developmentCredentials.postgres,
  POSTGRES_PORT: '5433',
  REDIS_PASSWORD: developmentCredentials.redis,
  REDIS_PORT: '6379',
}

test('development configuration binds to loopback and keeps persistent state', () => {
  const run = compose(
    developmentFile,
    'textora-dev-config',
    developmentEnvironment,
  )
  const { services, volumes } = JSON.parse(run(['config', '--format', 'json']))

  assert.deepEqual(Object.keys(services).sort(), ['postgres', 'redis'])
  assert.equal(services.postgres.ports[0].host_ip, '127.0.0.1')
  assert.equal(services.postgres.ports[0].published, '5433')
  assert.equal(services.redis.ports[0].host_ip, '127.0.0.1')
  assert.equal(services.redis.ports[0].published, '6379')
  assert.equal(services.postgres.volumes[0].source, 'postgres-data')
  assert.equal(services.redis.volumes[0].source, 'redis-data')
  assert.deepEqual(Object.keys(volumes).sort(), ['postgres-data', 'redis-data'])
})

test('test configuration uses distinct credentials and temporary state on loopback', () => {
  const dev = compose(
    developmentFile,
    'textora-dev-config',
    developmentEnvironment,
  )
  const { run: isolated } = testStack('textora-test-config')
  const { services, volumes } = JSON.parse(
    isolated(['config', '--format', 'json']),
  )
  const { services: development } = JSON.parse(
    dev(['config', '--format', 'json']),
  )

  for (const name of ['postgres', 'redis']) {
    assert.equal(services[name].image, development[name].image)
    assert.match(services[name].image, /@sha256:[a-f0-9]{64}$/)
    assert.ok(services[name].healthcheck.test.length > 1)
    assert.equal(services[name].ports[0].host_ip, '127.0.0.1')
    assert.equal(Number(services[name].ports[0].published ?? 0), 0)
  }
  assert.equal(services.postgres.environment.POSTGRES_DB, 'textora_test')
  assert.equal(services.postgres.environment.POSTGRES_USER, 'textora_test')
  for (const [service, variable] of [
    ['postgres', 'POSTGRES_PASSWORD'],
    ['redis', 'REDIS_PASSWORD'],
  ]) {
    const password = services[service].environment[variable]
    assert.ok(
      /^[A-Za-z0-9_-]{32}$/.test(password ?? ''),
      `Missing generated ${service} credential`,
    )
    assert.ok(
      password !== development[service].environment[variable],
      `${service} credentials must be distinct`,
    )
  }
  assert.deepEqual(services.postgres.tmpfs, ['/var/lib/postgresql/data'])
  assert.deepEqual(services.redis.tmpfs, ['/data'])
  assert.ok(
    services.postgres.volumes.every(
      (volume) => volume.type === 'bind' && volume.read_only,
    ),
  )
  assert.deepEqual(volumes ?? {}, {})
})

function query(run, sql) {
  const command =
    'export PGPASSWORD="$POSTGRES_PASSWORD"; exec psql -X -w -At -v ON_ERROR_STOP=1 ' +
    '-h 127.0.0.1 -U "$POSTGRES_USER" -d "$POSTGRES_DB"'
  return run(['exec', '-T', 'postgres', 'sh', '-ec', command], sql)
}

function redis(run, ...args) {
  const command =
    'export REDISCLI_AUTH="$REDIS_PASSWORD"; exec redis-cli --raw "$@"'
  return run([
    'exec',
    '-T',
    'redis',
    'sh',
    '-ec',
    command,
    'redis-cli',
    ...args,
  ])
}

async function verifyPort(port) {
  const socket = createConnection({ host: '127.0.0.1', port })
  socket.setTimeout(5000, () =>
    socket.destroy(new Error(`Connection to port ${port} timed out`)),
  )
  try {
    await once(socket, 'connect')
  } finally {
    socket.destroy()
  }
}

test('both stacks start healthy and keep PostgreSQL and Redis state separate', async (t) => {
  const suffix = randomBytes(6).toString('hex')
  const development = compose(developmentFile, `textora-dev-check-${suffix}`, {
    ...developmentEnvironment,
    POSTGRES_PORT: '0',
    REDIS_PORT: '0',
  })
  const {
    run: isolated,
    databaseUrl,
    redisUrl,
  } = testStack(`textora-test-${suffix}`)
  development(['ps', '--quiet'])

  for (const run of [development, isolated]) {
    t.after(() => run(['down', '--volumes']))
    run(['up', '--detach', '--wait', '--wait-timeout', '120'])
  }

  const ports = [development, isolated].flatMap((run) =>
    [
      ['postgres', '5432'],
      ['redis', '6379'],
    ].map(([service, port]) => {
      const published = run(['port', service, port])
      assert.match(published, /^127\.0\.0\.1:\d+$/)
      return Number(published.split(':')[1])
    }),
  )
  assert.equal(new Set(ports).size, 4)
  await Promise.all(ports.map(verifyPort))

  const vectorQuery =
    "SELECT current_database(), current_setting('server_version_num')::int / 10000, '[1,0]'::vector <=> '[0,1]'::vector;"
  assert.equal(query(development, vectorQuery), 'textora_dev_check|17|1')
  assert.equal(query(isolated, vectorQuery), 'textora_test|17|1')
  assert.equal(
    query(development, 'CREATE TABLE infrastructure_probe (value text);'),
    'CREATE TABLE',
  )
  assert.equal(
    query(isolated, "SELECT to_regclass('infrastructure_probe') IS NULL;"),
    't',
  )

  for (const run of [development, isolated]) {
    assert.equal(redis(run, 'ping'), 'PONG')
    assert.match(
      redis(run, 'config', 'get', 'appendonly'),
      /^appendonly\r?\nyes$/,
    )
    assert.match(
      redis(run, 'config', 'get', 'maxmemory-policy'),
      /^maxmemory-policy\r?\nnoeviction$/,
    )
  }
  assert.equal(
    redis(development, 'set', 'textora:infrastructure-probe', 'development'),
    'OK',
  )
  assert.equal(
    redis(development, 'get', 'textora:infrastructure-probe'),
    'development',
  )
  assert.equal(redis(isolated, 'exists', 'textora:infrastructure-probe'), '0')

  const { verifyAuthentication } =
    await import('../../apps/api/tests/auth.integration.mjs')
  await t.test(
    'accounts and revocable sessions work against migrated PostgreSQL',
    (auth) => verifyAuthentication(auth, databaseUrl()),
  )
  const { verifyDashboard } =
    await import('../../apps/api/tests/dashboard.integration.mjs')
  await t.test(
    'dashboard analytics use authorized PostgreSQL rows',
    (dashboard) => verifyDashboard(dashboard, databaseUrl()),
  )
  const { verifyWorkspace } =
    await import('../../apps/api/tests/workspace.integration.mjs')
  await t.test(
    'organization, batch operations and history use private workspace state',
    (workspace) => verifyWorkspace(workspace, databaseUrl()),
  )
  const { verifyAccountControls } =
    await import('../../apps/api/tests/account-controls.integration.mjs')
  await t.test(
    'filtered exports, expiring grants and account controls use private workspace state',
    (account) => verifyAccountControls(account, databaseUrl()),
  )
  const { verifyDocumentStorage } =
    await import('../../apps/api/tests/documents.integration.mjs')
  await t.test(
    'document storage and lifecycle use real PostgreSQL and private files',
    (documents) => verifyDocumentStorage(documents, databaseUrl()),
  )
  const { verifySourceRepository } =
    await import('../../apps/api/tests/sources.integration.mjs')
  await t.test('private source repository uses real PostgreSQL', (sources) =>
    verifySourceRepository(sources, databaseUrl()),
  )
  const { verifySourceIndex } =
    await import('../../apps/api/tests/source-index.integration.mjs')
  await t.test(
    'source upload and lexical retrieval use real PostgreSQL',
    (sources) => verifySourceIndex(sources, databaseUrl()),
  )
  const { verifyAnalysis } =
    await import('../../apps/worker/tests/jobs.integration.mjs')
  await t.test(
    'local analysis uses durable PostgreSQL state and Redis delivery',
    (jobs) => verifyAnalysis(jobs, databaseUrl(), redisUrl()),
  )
  const { verifyDiscoveryQuota } =
    await import('../../apps/api/tests/discovery-quota.integration.mjs')
  await t.test(
    'OpenAlex quotas are shared by independent database clients',
    (quota) => verifyDiscoveryQuota(quota, databaseUrl()),
  )
  const { verifyConnected } =
    await import('../../apps/worker/tests/connected.integration.mjs')
  await t.test(
    'connected analysis uses licensed fixture evidence and durable cache',
    (connected) => verifyConnected(connected, databaseUrl()),
  )
  const { verifySemantic } =
    await import('../../apps/worker/tests/semantic.integration.mjs')
  await t.test(
    'semantic indexing and report review use owner-scoped pgvector data',
    (semantic) => verifySemantic(semantic, databaseUrl()),
  )
  const { verifyCitationReports } =
    await import('../../apps/worker/tests/citations.integration.mjs')
  await t.test(
    'citation locations belong to the authorized report version',
    (citations) => verifyCitationReports(citations, databaseUrl()),
  )
  const { verifyAdministration } =
    await import('../../apps/api/tests/admin.integration.mjs')
  await t.test(
    'administration exposes operational health only to authorized sessions',
    (admin) => verifyAdministration(admin, databaseUrl()),
  )
  const { verifySecurity } =
    await import('../../apps/api/tests/security.integration.mjs')
  await t.test('one account cannot reach the records of another', (security) =>
    verifySecurity(security, databaseUrl()),
  )
  // Cleanup covers the whole deployment, so it runs after the other suites.
  const { verifyStorageManagement } =
    await import('../../apps/api/tests/storage-management.integration.mjs')
  await t.test(
    'limits, cleanup and retention are enforced against PostgreSQL and private files',
    (storage) => verifyStorageManagement(storage, databaseUrl()),
  )
})
