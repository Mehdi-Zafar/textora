import assert from 'node:assert/strict'
import { randomBytes, randomUUID } from 'node:crypto'
import { performance } from 'node:perf_hooks'
import test from 'node:test'
import request from 'supertest'
import { createApp } from '../dist/app.js'
import { loadConfig } from '../dist/config.js'
import { eligiblePhrase } from '../dist/connected-settings.js'
import { createLogger } from '../dist/logger.js'
import { apiRoutes } from '../dist/routes.js'
import { operations } from './security-operations.mjs'

const token = randomBytes(32).toString('base64url')
const config = loadConfig({
  DATABASE_URL: 'postgresql://unused.invalid/unused',
  TEXTORA_ANALYSIS_TOKEN: 'a'.repeat(32),
})
const reads = new Set(['count', 'findFirst', 'findMany', 'findUnique'])

// Records every database call. Only session lookups and empty reads succeed.
function fakeDatabase() {
  const calls = []
  const user = {
    id: randomUUID(),
    email: 'reader@example.test',
    deletionStartedAt: null,
    isAdmin: false,
  }
  const model = (name) =>
    new Proxy(
      {},
      {
        get: (_target, operation) => async () => {
          if (name === 'session' && operation === 'findUnique') return { user }
          calls.push(`${name}.${String(operation)}`)
          if (!reads.has(operation)) throw new Error('Unexpected write.')
          return operation === 'findMany'
            ? []
            : operation === 'count'
              ? 0
              : null
        },
      },
    )
  const database = new Proxy(
    {},
    {
      get: (_target, name) =>
        String(name).startsWith('$')
          ? async () => {
              calls.push(name)
              throw new Error('Unexpected database access.')
            }
          : model(name),
    },
  )
  return { database, calls }
}

async function start() {
  const { database, calls } = fakeDatabase()
  const routes = await apiRoutes(config, database, {})
  return {
    calls,
    routes,
    api: request(createApp(createLogger('silent'), routes)),
  }
}
const isWrite = ({ method }) => method !== 'get'

test('every mounted route is documented and every documented route is mounted', async () => {
  const { routes } = await start()
  const mounted = new Set()
  const walk = (router) => {
    for (const { route, handle } of router.stack) {
      if (route)
        for (const path of [route.path].flat())
          for (const layer of route.stack)
            mounted.add(
              `${layer.method} ${path.replace(/:\w+/gu, '{}').replace(/\/$/u, '')}`,
            )
      else if (handle.stack) walk(handle)
    }
  }
  walk(routes)
  const documented = operations.map(
    ({ method, path }) => `${method} ${path.replace(/\{\w+\}/gu, '{}')}`,
  )
  // Express keeps no mount path, so a mounted route matches a documented path ending.
  const matches = (route, operation) => {
    const [method, path] = [
      route.slice(0, route.indexOf(' ')),
      route.slice(route.indexOf(' ') + 1),
    ]
    return operation.startsWith(`${method} `) && operation.endsWith(path)
  }
  assert.ok(mounted.size > 50)
  assert.deepEqual(
    [...mounted].filter(
      (route) => !documented.some((op) => matches(route, op)),
    ),
    [],
  )
  assert.deepEqual(
    documented.filter(
      (op) => ![...mounted].some((route) => matches(route, op)),
    ),
    [],
  )
})

test('private routes refuse anonymous requests before reading any data', async () => {
  const { api, calls } = await start()
  const secured = operations.filter(({ secured }) => secured)
  assert.ok(secured.length > 50)
  for (const { method, url, body } of secured)
    for (const cookie of ['', `textora_session=${'x'.repeat(42)}`]) {
      const response = await api[method](url)
        .set({ Origin: config.origin, Cookie: cookie })
        .send(body)
      assert.equal(response.status, 401, `${method} ${url}`)
    }
  assert.deepEqual(calls, [])
})

test('every write refuses a missing or foreign origin without changing data', async () => {
  const { api, calls } = await start()
  const writes = operations.filter(isWrite)
  assert.ok(writes.length > 30)
  for (const { method, path, url, body } of writes)
    for (const origin of [undefined, 'null', 'https://attacker.example']) {
      const operation = api[method](url).set(
        'Cookie',
        `textora_session=${token}`,
      )
      if (origin) operation.set('Origin', origin)
      const response = await operation.send(body)
      // Share management looks up the report first and finds none here.
      const expected = path.includes('/report/shares') ? 404 : 403
      assert.equal(response.status, expected, `${method} ${url} ${origin}`)
    }
  assert.deepEqual(
    calls.filter((call) => !reads.has(call.split('.')[1])),
    [],
  )
})

test('every response carries restrictive browser headers', async () => {
  const { api } = await start()
  for (const path of ['/health/live', '/v1/auth/me', '/missing', '/%zz']) {
    const { headers } = await api.get(path)
    assert.equal(headers['x-content-type-options'], 'nosniff', path)
    assert.equal(headers['cache-control'], 'no-store', path)
    assert.equal(headers['referrer-policy'], 'no-referrer', path)
    assert.equal(headers['cross-origin-resource-policy'], 'same-origin', path)
    assert.equal(
      headers['content-security-policy'],
      "default-src 'none'; frame-ancestors 'none'",
      path,
    )
    assert.equal(headers['access-control-allow-origin'], undefined, path)
  }
})

test('the phrase check stays correct and fast for a hostile document', () => {
  const phrase = 'alpha beta gamma'
  const reference = (text, quotations) => {
    for (
      let at = text.indexOf(phrase);
      at >= 0;
      at = text.indexOf(phrase, at + phrase.length)
    )
      if (!quotations.some(([a, b]) => at < b && at + phrase.length > a))
        return true
    return false
  }
  const text = `${phrase}. `.repeat(6)
  const step = phrase.length + 2
  for (let mask = 0; mask < 64; mask++) {
    const quotations = [0, 1, 2, 3, 4, 5]
      .filter((index) => mask & (1 << index))
      .map((index) => [index * step + 3, index * step + 5])
      .reverse()
    if (mask % 3 === 0) quotations.push([0, step * 2])
    assert.equal(
      eligiblePhrase(text, phrase, quotations, null),
      reference(text, quotations),
      `mask ${mask}`,
    )
  }

  // Comparing every occurrence with every quotation would need five billion steps.
  const count = 100_000
  const quoted = `"${phrase}" `
  const ranges = Array.from({ length: count }, (_, index) => [
    index * quoted.length,
    (index + 1) * quoted.length - 1,
  ])
  const startedAt = performance.now()
  assert.equal(
    eligiblePhrase(quoted.repeat(count), phrase, ranges, null),
    false,
  )
  assert.ok(performance.now() - startedAt < 3000)
})
