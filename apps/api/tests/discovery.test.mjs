import assert from 'node:assert/strict'
import test from 'node:test'
import { setTimeout } from 'node:timers/promises'
import { createDiscoveryRuntime } from '@textora/api/discovery-runtime'
import { loadConfig } from '../dist/config.js'
import { createDiscoveryService } from '../dist/discovery.js'

const consent = { hasConsent: () => true }
const limits = {
  requestsPerProvider: 2,
  candidatesPerRequest: 2,
  timeoutMs: 30_000,
}
const query = { operation: 'search', query: '  temperate estuaries  ' }
const lookup = { operation: 'doi-lookup', doi: '10.1234/marsh' }

function provider(run, id = 'fixture') {
  return { id, operations: ['search'], run }
}

test('discovery config requires explicit booleans and enforces hard budget ceilings', () => {
  assert.deepEqual(
    loadConfig({
      TEXTORA_CONNECTED_DISCOVERY: 'true',
      TEXTORA_CROSSREF_ENABLED: 'true',
      TEXTORA_CROSSREF_MAILTO: 'operator@example.test',
      TEXTORA_DISCOVERY_REQUESTS_PER_PROVIDER: '1',
      TEXTORA_DISCOVERY_CANDIDATES_PER_REQUEST: '5',
      TEXTORA_DISCOVERY_TIMEOUT_MS: '20000',
    }).discovery,
    {
      enabled: true,
      crossref: { enabled: true, mailto: 'operator@example.test' },
      openAlex: { enabled: false, key: undefined },
      europePmc: false,
      searxngUrl: undefined,
      limits: {
        requestsPerProvider: 1,
        candidatesPerRequest: 5,
        timeoutMs: 20_000,
      },
    },
  )
  const fields = {
    TEXTORA_CONNECTED_DISCOVERY: 'yes',
    TEXTORA_CROSSREF_ENABLED: '1',
    TEXTORA_CROSSREF_MAILTO: 'private text',
    TEXTORA_DISCOVERY_REQUESTS_PER_PROVIDER: '4',
    TEXTORA_DISCOVERY_CANDIDATES_PER_REQUEST: '0',
    TEXTORA_DISCOVERY_TIMEOUT_MS: '45001',
  }
  assert.throws(
    () => loadConfig(fields),
    (error) => {
      assert.deepEqual(error.fields, Object.keys(fields))
      return true
    },
  )
})

test('the production runtime requires both operator flags and provider-specific DOI consent', async () => {
  const fetcher = async () => assert.fail('unexpected network request')
  for (const flags of [
    {},
    { TEXTORA_CONNECTED_DISCOVERY: 'true' },
    { TEXTORA_CROSSREF_ENABLED: 'true' },
  ]) {
    const job = createDiscoveryRuntime(
      loadConfig(flags).discovery,
      fetcher,
    ).startJob(consent)
    assert.equal((await job.run('crossref', lookup)).status, 'disabled')
  }
  const runtime = createDiscoveryRuntime(
    loadConfig({
      TEXTORA_CONNECTED_DISCOVERY: 'true',
      TEXTORA_CROSSREF_ENABLED: 'true',
    }).discovery,
    fetcher,
  )
  assert.equal(
    (await runtime.startJob().run('crossref', lookup)).status,
    'consent-required',
  )
  const searchOnly = runtime.startJob({
    hasConsent: (id, operation) => id === 'crossref' && operation === 'search',
  })
  assert.equal(
    (await searchOnly.run('crossref', lookup)).status,
    'consent-required',
  )
  assert.equal((await searchOnly.run('crossref', query)).status, 'unsupported')
  assert.equal(
    (await runtime.startJob(consent).run('unknown', lookup)).status,
    'disabled',
  )
})

test('dispatch bounds fragments and candidates and accounts for each job and provider', async () => {
  const candidate = { canonicalUrl: 'https://example.test/source', authors: [] }
  let sent = 0
  const run = async (request, context) => {
    assert.equal(request.query, 'temperate estuaries')
    assert.equal(context.candidateLimit, 2)
    assert.equal(context.reserveRequest(), true)
    assert.equal(context.reserveRequest(), false)
    sent++
    return { status: 'complete', candidates: [candidate, candidate, candidate] }
  }
  const service = createDiscoveryService({ enabled: true, limits }, [
    provider(run),
    provider(run, 'other'),
  ])
  const job = service.startJob(consent)
  for (const invalid of [' ', 'é'.repeat(129), 'before\0after']) {
    const result = await job.run('fixture', { ...query, query: invalid })
    assert.equal(result.status, 'invalid-input')
    assert.equal(result.requestsSent, 0)
  }
  const first = await job.run('fixture', query)
  assert.equal(first.status, 'partial')
  assert.equal(first.requestsSent, 1)
  assert.equal(first.candidates.length, 2)
  await job.run('fixture', query)
  assert.equal((await job.run('fixture', query)).status, 'budget-exhausted')
  assert.equal((await job.run('other', query)).requestsSent, 1)
  assert.equal(
    (await service.startJob(consent).run('fixture', query)).requestsSent,
    1,
  )
  assert.equal(sent, 4)
})

test('only dispatched discovery contributes provider outcome telemetry', async () => {
  const observed = []
  const service = createDiscoveryService(
    { enabled: true, limits },
    [
      provider(async (_request, context) => {
        if (!context.reserveRequest()) return { status: 'unavailable' }
        return { status: 'limited', retryAfterMs: 5000 }
      }),
    ],
    (...outcome) => observed.push(outcome),
  )
  await service.startJob().run('fixture', query)
  const job = service.startJob(consent)
  await job.run('fixture', { operation: 'search', query: '' })
  await job.run('fixture', query)
  assert.deepEqual(observed, [['fixture', 'limited']])
})

test('concurrent calls cannot overspend a job and failures still count as dispatched', async () => {
  let release
  const ready = new Promise((resolve) => {
    release = resolve
  })
  let attempts = 0
  const adapter = provider(async (_request, context) => {
    await ready
    if (!context.reserveRequest()) return { status: 'limited' }
    attempts++
    throw new Error('untrusted transport details')
  })
  const job = createDiscoveryService({ enabled: true, limits }, [
    adapter,
  ]).startJob(consent)
  const results = Promise.all(
    Array.from({ length: 3 }, () => job.run('fixture', query)),
  )
  release()
  assert.deepEqual(
    (await results).map(({ status, requestsSent }) => ({
      status,
      requestsSent,
    })),
    [
      { status: 'unavailable', requestsSent: 1 },
      { status: 'unavailable', requestsSent: 1 },
      { status: 'budget-exhausted', requestsSent: 0 },
    ],
  )
  assert.equal(attempts, 2)
})

test('revoked consent stops dispatch and discards in-flight metadata', async () => {
  let allowed = true
  let revokeBeforeDispatch = true
  const adapter = provider(async (_request, context) => {
    if (revokeBeforeDispatch) allowed = false
    if (!context.reserveRequest()) return { status: 'unavailable' }
    allowed = false
    return {
      status: 'complete',
      candidates: [{ canonicalUrl: 'https://example.test/source' }],
    }
  })
  const job = createDiscoveryService({ enabled: true, limits }, [
    adapter,
  ]).startJob({ hasConsent: () => allowed })
  const before = await job.run('fixture', query)
  assert.equal(before.status, 'consent-required')
  assert.equal(before.requestsSent, 0)
  allowed = true
  revokeBeforeDispatch = false
  const during = await job.run('fixture', query)
  assert.equal(during.status, 'consent-required')
  assert.equal(during.requestsSent, 1)
  assert.deepEqual(during.candidates, [])
})

test('job time and cancellation are distinct from provider failure', async () => {
  const adapter = provider(async (_request, context) => {
    if (!context.reserveRequest()) return { status: 'unavailable' }
    await setTimeout(1000, undefined, { signal: context.signal })
    assert.fail('expected aborted request')
  })
  const timed = createDiscoveryService(
    { enabled: true, limits: { ...limits, timeoutMs: 30 } },
    [adapter],
  ).startJob(consent)
  const result = await timed.run('fixture', query)
  assert.equal(result.status, 'timed-out')
  assert.equal(result.requestsSent, 1)
  assert.equal((await timed.run('fixture', query)).status, 'budget-exhausted')

  const controller = new globalThis.AbortController()
  const job = createDiscoveryService({ enabled: true, limits }, [
    adapter,
  ]).startJob({ ...consent, signal: controller.signal })
  const pending = job.run('fixture', query)
  controller.abort()
  const cancelled = await pending
  assert.equal(cancelled.status, 'cancelled')
  assert.equal(cancelled.requestsSent, 1)
  assert.equal((await job.run('fixture', query)).requestsSent, 0)
})
