import assert from 'node:assert/strict'
import test from 'node:test'
import { URL } from 'node:url'
import { createDiscoveryRuntime } from '../dist/discovery-runtime.js'
import { loadConfig } from '../dist/config.js'

const { Response } = globalThis
const phrase = 'temperate estuary wetlands'
const request = { operation: 'search', query: phrase }
const consent = {
  hasConsent: (provider, operation) =>
    provider === 'openalex' && operation === 'search',
}
const flags = {
  TEXTORA_CONNECTED_DISCOVERY: 'true',
  TEXTORA_OPENALEX_ENABLED: 'true',
}
const pricing = {
  daily_budget_usd: 0.1,
  daily_remaining_usd: 0.1,
  prepaid_balance_usd: 0,
  resets_in_seconds: 365,
  endpoint_costs_usd: { search: 0.001 },
}
const result = {
  results: [
    {
      id: 'https://openalex.org/W123',
      doi: 'https://doi.org/10.1234/MARSH',
      title: '<i>Estuary</i> ecology',
      publication_year: 2025,
      authorships: [{ author: { display_name: 'Élise Sato' } }],
    },
    { id: 'unexpected record' },
  ],
}

function fixture(respond, settings = flags, reserve = true) {
  const calls = []
  const reservations = []
  const reconciliations = []
  const runtime = createDiscoveryRuntime(
    loadConfig(settings).discovery,
    async (url, init) => {
      const target = new URL(url)
      calls.push({ target, init })
      assert.equal(target.origin, 'https://api.openalex.org')
      assert.equal(init.redirect, 'error')
      return respond(target, init)
    },
    async (...details) => {
      reservations.push(details)
      if (reserve)
        return async (...settlement) => {
          reconciliations.push(settlement)
        }
    },
  )
  return { runtime, calls, reservations, reconciliations }
}

test('OpenAlex requires operator opt-in, a shared ledger and search-specific consent', async () => {
  for (const config of [
    { TEXTORA_OPENALEX_ENABLED: 'true' },
    { TEXTORA_CONNECTED_DISCOVERY: 'true' },
  ]) {
    const { runtime, calls } = fixture(
      () => assert.fail('Unexpected transport call'),
      config,
    )
    assert.equal(
      (await runtime.startJob(consent).run('openalex', request)).status,
      'disabled',
    )
    assert.equal(calls.length, 0)
  }
  const { runtime, calls, reservations } = fixture(() =>
    assert.fail('Unexpected transport call'),
  )
  const job = runtime.startJob({
    hasConsent: (_provider, operation) => operation === 'doi-lookup',
  })
  assert.equal((await job.run('openalex', request)).status, 'consent-required')
  assert.equal(calls.length, 0)
  assert.equal(reservations.length, 0)
  const noLedger = createDiscoveryRuntime(loadConfig(flags).discovery, () =>
    assert.fail(),
  )
  assert.equal(
    (await noLedger.startJob(consent).run('openalex', request)).status,
    'disabled',
  )
})

test('OpenAlex normalizes candidates and reconciles the search cost after preflight', async () => {
  const { runtime, calls, reservations, reconciliations } = fixture((target) =>
    target.pathname === '/rate-limit'
      ? Response.json({ rate_limit: pricing })
      : Response.json(result, {
          headers: {
            'X-RateLimit-Credits-Used': '9',
            'X-RateLimit-Remaining': '991',
          },
        }),
  )
  const response = await runtime.startJob(consent).run('openalex', request)
  assert.equal(response.status, 'partial')
  assert.equal(response.requestsSent, 1)
  const [{ evidence, ...metadata }] = response.candidates
  assert.equal(response.candidates.length, 1)
  assert.deepEqual(metadata, {
    title: 'Estuary ecology',
    authors: ['Élise Sato'],
    year: 2025,
    doi: '10.1234/marsh',
    canonicalUrl: 'https://doi.org/10.1234/marsh',
    access: 'unknown',
    licenseUrls: [],
    retrievalStatus: 'not-attempted',
    rights: 'unverified',
  })
  assert.equal(evidence.metadataUrl, 'https://api.openalex.org/works')
  assert.equal(evidence.identifier, 'https://openalex.org/W123')
  assert.match(evidence.responseSha256, /^[a-f0-9]{64}$/u)
  assert.deepEqual(
    calls.map(({ target }) => target.pathname),
    ['/rate-limit', '/works'],
  )
  assert.equal(calls[0].target.search, '')
  assert.deepEqual(Object.fromEntries(calls[1].target.searchParams), {
    search: phrase,
    per_page: '10',
    select: 'id,doi,title,publication_year,authorships',
  })
  assert.deepEqual(reservations, [['openalex', 500, 10]])
  assert.deepEqual(reconciliations, [[9, 0]])
})

test('OpenAlex checks remaining free allowance, advertised cost and prepaid status before sending the phrase', async () => {
  for (const [extra, status, delay] of [
    [{ daily_remaining_usd: 0.05 }, 'limited', 365_000],
    [{ prepaid_balance_usd: 1 }, 'unavailable', 60_000],
    [{ endpoint_costs_usd: { search: 0.002 } }, 'unavailable', 60_000],
    [{ daily_budget_usd: 100 }, 'unavailable', 60_000],
  ]) {
    const { runtime, calls, reconciliations } = fixture(() =>
      Response.json({ rate_limit: { ...pricing, ...extra } }),
    )
    const response = await runtime.startJob(consent).run('openalex', request)
    assert.equal(response.status, status)
    assert.equal(response.requestsSent, 0)
    assert.equal(calls.length, 1)
    assert.equal(calls[0].target.href, 'https://api.openalex.org/rate-limit')
    assert.deepEqual(reconciliations, [[0, delay]])
  }
})

test('a dedicated OpenAlex key travels only as an authorization header', async () => {
  const key = 'test_key_free_only'
  const { runtime, calls, reservations, reconciliations } = fixture(
    (target) =>
      target.pathname === '/rate-limit'
        ? Response.json({
            rate_limit: {
              ...pricing,
              daily_budget_usd: 1,
              daily_remaining_usd: 1,
            },
          })
        : new Response(null, { status: 429, headers: { 'Retry-After': '5' } }),
    { ...flags, TEXTORA_OPENALEX_FREE_KEY: key },
  )
  const response = await runtime.startJob(consent).run('openalex', request)
  assert.equal(response.status, 'limited')
  assert.equal(response.retryAfterMs, 5000)
  assert.equal(response.requestsSent, 1)
  assert.equal(calls.length, 2)
  for (const { target, init } of calls) {
    assert.equal(init.headers.Authorization, `Bearer ${key}`)
    assert.equal(target.href.includes(key), false)
  }
  assert.deepEqual(reservations, [['openalex', 5000, 10]])
  assert.deepEqual(reconciliations, [[10, 5000]])
})

test('OpenAlex holds the reserved charge when search usage is missing', async () => {
  const { runtime, reconciliations } = fixture((target) =>
    target.pathname === '/rate-limit'
      ? Response.json({ rate_limit: pricing })
      : Response.json(result),
  )
  const response = await runtime.startJob(consent).run('openalex', request)
  assert.equal(response.status, 'unavailable')
  assert.equal(response.requestsSent, 1)
  assert.deepEqual(response.candidates, [])
  assert.deepEqual(reconciliations, [[10, 365_000]])
})

test('an exhausted shared quota prevents OpenAlex traffic', async () => {
  const { runtime, calls, reservations } = fixture(
    () => assert.fail('Unexpected transport call'),
    flags,
    false,
  )
  const response = await runtime.startJob(consent).run('openalex', request)
  assert.equal(response.status, 'limited')
  assert.equal(response.requestsSent, 0)
  assert.equal(calls.length, 0)
  assert.deepEqual(reservations, [['openalex', 500, 10]])
})
