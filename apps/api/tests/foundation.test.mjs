import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import test from 'node:test'
import { fileURLToPath, URL } from 'node:url'
import { Router } from 'express'
import request from 'supertest'
import { createApp } from '../dist/app.js'
import { loadConfig } from '../dist/config.js'
import { createLogger } from '../dist/logger.js'

const contract = JSON.parse(
  readFileSync(
    new URL('../../../tests/fixtures/service-contract.json', import.meta.url),
    'utf8',
  ),
)
const openapi = JSON.parse(
  readFileSync(new URL('../openapi.json', import.meta.url), 'utf8'),
)
const uuid =
  /^[a-f0-9]{8}-[a-f0-9]{4}-4[a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}$/

function captureLogger() {
  const lines = []
  const logger = createLogger('info', {
    write: (line) => lines.push(JSON.parse(line)),
  })
  return { logger, lines }
}

function assertError(response, status) {
  assert.equal(response.status, status)
  assert.match(response.headers['x-request-id'], uuid)
  assert.deepEqual(response.body, {
    error: {
      ...contract.errors[status],
      requestId: response.headers['x-request-id'],
    },
  })
}

test('configuration defaults to loopback and accepts valid overrides', () => {
  const discovery = {
    enabled: false,
    crossref: { enabled: false, mailto: undefined },
    openAlex: { enabled: false, key: undefined },
    europePmc: false,
    searxngUrl: undefined,
    limits: {
      requestsPerProvider: 3,
      candidatesPerRequest: 10,
      timeoutMs: 45_000,
    },
  }
  const limits = {
    storageBytes: 1024 ** 3,
    documents: 1000,
    sources: 500,
    activeJobs: 10,
  }
  assert.deepEqual(loadConfig({}), {
    limits,
    retentionDays: undefined,
    host: '127.0.0.1',
    port: 3000,
    logLevel: 'info',
    origin: 'http://127.0.0.1:5173',
    databaseUrl: undefined,
    storageDir: undefined,
    analysisUrl: undefined,
    analysisToken: undefined,
    semanticIndexEnabled: false,
    discovery,
  })
  assert.deepEqual(
    loadConfig({
      API_HOST: '::1',
      API_PORT: '65535',
      TEXTORA_LOG_LEVEL: 'warn',
      TEXTORA_STORAGE_DIR: './data/private',
      TEXTORA_SEMANTIC_INDEX_ENABLED: 'true',
      TEXTORA_ACCOUNT_STORAGE_MIB: '5',
      TEXTORA_ACCOUNT_DOCUMENTS: '20',
      TEXTORA_ACCOUNT_SOURCES: '30',
      TEXTORA_ACCOUNT_ACTIVE_JOBS: '2',
      TEXTORA_ANALYSIS_RETENTION_DAYS: '90',
    }),
    {
      limits: {
        storageBytes: 5 * 1024 ** 2,
        documents: 20,
        sources: 30,
        activeJobs: 2,
      },
      retentionDays: 90,
      host: '::1',
      port: 65535,
      logLevel: 'warn',
      origin: 'http://127.0.0.1:5173',
      databaseUrl: undefined,
      analysisUrl: undefined,
      analysisToken: undefined,
      semanticIndexEnabled: true,
      discovery,
      storageDir: fileURLToPath(
        new URL('../../../data/private', import.meta.url),
      ),
    },
  )
})

test('invalid configuration reports only the relevant field names', () => {
  for (const port of ['', '0', '65536', '3.0', '3e3', '3\n', ' 3000']) {
    assert.throws(() => loadConfig({ API_PORT: port }), {
      fields: ['API_PORT'],
    })
  }
  assert.throws(
    () =>
      loadConfig({ API_HOST: 'example.invalid', TEXTORA_LOG_LEVEL: 'verbose' }),
    { fields: ['API_HOST', 'TEXTORA_LOG_LEVEL'] },
  )
  assert.throws(
    () =>
      loadConfig({
        WEB_ORIGIN: 'http://example.invalid',
        DATABASE_URL: 'file:///local',
      }),
    { fields: ['WEB_ORIGIN', 'DATABASE_URL'] },
  )
  assert.throws(
    () => loadConfig({ WEB_ORIGIN: 'invalid', DATABASE_URL: 'invalid' }),
    {
      fields: ['WEB_ORIGIN', 'DATABASE_URL'],
    },
  )
})

test('account limits and retention reject unsafe values', () => {
  for (const name of [
    'TEXTORA_ACCOUNT_STORAGE_MIB',
    'TEXTORA_ACCOUNT_DOCUMENTS',
    'TEXTORA_ACCOUNT_SOURCES',
    'TEXTORA_ACCOUNT_ACTIVE_JOBS',
    'TEXTORA_ANALYSIS_RETENTION_DAYS',
  ])
    for (const value of ['0', '-1', '1.5', '1e3', 'none', '99999999'])
      assert.throws(() => loadConfig({ [name]: value }), { fields: [name] })
  assert.equal(
    loadConfig({ TEXTORA_ANALYSIS_RETENTION_DAYS: '' }).retentionDays,
    undefined,
  )
})

test('storage paths cannot overlap the repository sources or web assets', () => {
  for (const path of [
    '.',
    '..',
    './apps/web/public',
    './apps/web/dist',
    './data/../apps',
    '\0',
  ]) {
    assert.throws(() => loadConfig({ TEXTORA_STORAGE_DIR: path }), {
      fields: ['TEXTORA_STORAGE_DIR'],
    })
  }
  const outside = resolve(
    fileURLToPath(new URL('../../../../', import.meta.url)),
    'textora-private',
  )
  assert.equal(loadConfig({ TEXTORA_STORAGE_DIR: outside }).storageDir, outside)
})

test('health routes conform to the shared fixture and public OpenAPI document', async () => {
  const { logger, lines } = captureLogger()
  const app = createApp(logger)
  const requestIds = new Set()

  for (const [path, body] of Object.entries(contract.health)) {
    const response = await request(app).get(path).expect(200, body)
    const responseSchema =
      openapi.paths[path].get.responses['200'].content['application/json']
        .schema
    assert.equal(responseSchema.properties.status.const, body.status)
    assert.equal(response.headers['cache-control'], 'no-store')
    assert.equal(response.headers['x-powered-by'], undefined)
    assert.match(response.headers['x-request-id'], uuid)
    requestIds.add(response.headers['x-request-id'])
    await request(app).head(path).expect(200)
  }

  assert.equal(requestIds.size, 2)
  assert.ok(
    lines.every(
      (line) => line.msg === 'request_completed' && line.statusCode === 200,
    ),
  )
})

test('routing errors use the shared envelope and ignore client-supplied request IDs', async () => {
  const { logger, lines } = captureLogger()
  const app = createApp(logger)
  const response = await request(app)
    .get('/missing?draft=unpublished-note')
    .set('X-Request-ID', 'client-provided')
  assertError(response, 404)
  const method = await request(app).post('/health/live')
  assertError(method, 405)
  assert.equal(method.headers.allow, 'GET, HEAD')
  assert.ok(!JSON.stringify(lines).includes('client-provided'))
  assert.ok(!JSON.stringify(lines).includes('unpublished-note'))
})

test('unexpected errors keep internal details out of the response and logs', async () => {
  const { logger, lines } = captureLogger()
  const routes = Router().get('/unexpected', async () => {
    throw new Error('synthetic internal detail')
  })
  const response = await request(createApp(logger, routes)).get('/unexpected')
  assertError(response, 500)
  assert.ok(
    !JSON.stringify({ response: response.body, lines }).includes(
      'synthetic internal detail',
    ),
  )
  assert.ok(
    lines.some(
      (line) =>
        line.msg === 'request_failed' &&
        line.level === 'error' &&
        line.requestId === response.headers['x-request-id'],
    ),
  )
})
