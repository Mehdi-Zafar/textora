import assert from 'node:assert/strict'
import { once } from 'node:events'
import { createServer } from 'node:http'
import test from 'node:test'
import { setTimeout } from 'node:timers/promises'
import { URLSearchParams } from 'node:url'
import { loadConfig } from '../dist/config.js'
import { createDiscoveryRuntime } from '../dist/discovery-runtime.js'

const { AbortController, Response } = globalThis
const origin = 'https://search.example.test'
const endpoint = `${origin}/search`
const flags = {
  TEXTORA_CONNECTED_DISCOVERY: 'true',
  TEXTORA_SEARXNG_URL: origin,
}
const request = { operation: 'search', query: 'café coastal wetlands' }
const consent = {
  hasConsent: (provider, operation) =>
    provider === 'searxng' && operation === 'search',
}
const results = {
  number_of_results: 90_000,
  results: [
    {
      url: 'HTTPS://Research.example.test:443/field-notes#page',
      title: '<b>Coastal</b> field notes',
      engine: 'mojeek',
      engines: ['mojeek', 'brave'],
      content: 'Unverified search snippet',
    },
    {
      url: 'https://docs.example.test/coast?edition=2',
      title: 'Wetland observations',
      engine: 'brave',
    },
    { url: 'https://research.example.test/third', engine: 'another engine' },
  ],
  unresponsive_engines: [['duckduckgo', 'Untrusted upstream message']],
}

function fixture(respond, environment = flags, canReserve = () => true) {
  const calls = []
  const reservations = []
  const settlements = []
  const runtime = createDiscoveryRuntime(
    loadConfig(environment).discovery,
    async (url, options) => {
      calls.push({ url, options })
      return respond(url, options)
    },
    async (...values) => {
      reservations.push(values)
      if (canReserve())
        return async (...settlement) => {
          settlements.push(settlement)
        }
    },
  )
  return { runtime, calls, reservations, settlements }
}

test('SearXNG requires a trusted configured origin, global opt-in and search consent', async () => {
  assert.equal(
    loadConfig({ TEXTORA_SEARXNG_URL: `${origin}/` }).discovery.searxngUrl,
    origin,
  )
  assert.equal(
    loadConfig({ TEXTORA_SEARXNG_URL: 'http://localhost:8080' }).discovery
      .searxngUrl,
    'http://localhost:8080',
  )
  for (const url of [
    'http://example.test',
    'https://user:password@example.test',
    `${origin}/search`,
    `${origin}?format=html`,
    `${origin}#fragment`,
  ]) {
    assert.throws(
      () => loadConfig({ TEXTORA_SEARXNG_URL: url }),
      (error) => error.fields.includes('TEXTORA_SEARXNG_URL'),
    )
  }
  for (const environment of [
    { TEXTORA_CONNECTED_DISCOVERY: 'true' },
    { TEXTORA_SEARXNG_URL: origin },
  ]) {
    const { runtime, calls } = fixture(
      () => assert.fail('Unexpected request'),
      environment,
    )
    assert.equal(
      (await runtime.startJob(consent).run('searxng', request)).status,
      'disabled',
    )
    assert.equal(calls.length, 0)
  }
  const { runtime, calls, reservations } = fixture(() =>
    assert.fail('Unexpected request'),
  )
  const wrongConsent = { hasConsent: (provider) => provider === 'openalex' }
  assert.equal(
    (await runtime.startJob(wrongConsent).run('searxng', request)).status,
    'consent-required',
  )
  const doi = { operation: 'doi-lookup', doi: '10.1234/coast' }
  assert.equal(
    (await runtime.startJob(consent).run('searxng', doi)).status,
    'unsupported',
  )
  assert.deepEqual(reservations, [])
  assert.deepEqual(calls, [])
})

test('SearXNG sends a bounded form query and returns auditable metadata and upstream coverage', async () => {
  const fixtureEnv = { ...flags, TEXTORA_DISCOVERY_CANDIDATES_PER_REQUEST: '2' }
  const { runtime, calls, reservations, settlements } = fixture(
    () => Response.json(results),
    fixtureEnv,
  )
  const outcome = await runtime.startJob(consent).run('searxng', request)
  assert.equal(outcome.status, 'partial')
  assert.equal(outcome.requestsSent, 1)
  assert.equal(outcome.httpStatus, 200)
  assert.deepEqual(outcome.upstream, {
    returnedResults: 3,
    examinedResults: 2,
    resultEngines: ['brave', 'mojeek'],
    unresponsiveEngines: ['duckduckgo'],
  })
  assert.equal(calls.length, 1)
  const [{ url, options }] = calls
  assert.equal(url, endpoint)
  assert.equal(options.method, 'POST')
  assert.equal(options.redirect, 'error')
  assert.equal(options.credentials, 'omit')
  assert.equal(options.headers.Authorization, undefined)
  assert.deepEqual(Object.fromEntries(options.body), {
    q: request.query,
    format: 'json',
    categories: 'general',
    pageno: '1',
    safesearch: '2',
  })
  assert.equal(outcome.candidates.length, 2)
  const [{ evidence, ...metadata }, second] = outcome.candidates
  assert.deepEqual(metadata, {
    title: 'Coastal field notes',
    canonicalUrl: 'https://research.example.test/field-notes',
    authors: [],
    access: 'unknown',
    licenseUrls: [],
    rights: 'unverified',
    retrievalStatus: 'not-attempted',
  })
  assert.equal(second.canonicalUrl, 'https://docs.example.test/coast?edition=2')
  assert.equal(evidence.identifier, metadata.canonicalUrl)
  assert.equal(evidence.metadataUrl, endpoint)
  assert.match(evidence.responseSha256, /^[a-f0-9]{64}$/u)
  assert.equal(
    JSON.stringify(outcome).includes('Unverified search snippet'),
    false,
  )
  assert.equal(
    JSON.stringify(outcome).includes('Untrusted upstream message'),
    false,
  )
  assert.deepEqual(reservations, [['searxng', 0, 0]])
  assert.deepEqual(settlements, [[0, 0]])
})

test('the normal internal SearXNG runtime sends form data to an operator loopback origin', async (t) => {
  let observed
  const server = createServer(async (incoming, response) => {
    incoming.setEncoding('utf8')
    let body = ''
    for await (const part of incoming) body += part
    observed = {
      method: incoming.method,
      path: incoming.url,
      type: incoming.headers['content-type'],
      query: new URLSearchParams(body).get('q'),
      authorization: incoming.headers.authorization,
    }
    response.writeHead(200, { 'Content-Type': 'application/json' })
    response.end(JSON.stringify({ results: [], unresponsive_engines: [] }))
  })
  server.listen(0, '127.0.0.1')
  t.after(() => {
    server.closeAllConnections()
    return new Promise((resolve) => server.close(resolve))
  })
  await once(server, 'listening')
  const config = loadConfig({
    ...flags,
    TEXTORA_SEARXNG_URL: `http://127.0.0.1:${server.address().port}`,
  }).discovery
  const runtime = createDiscoveryRuntime(
    config,
    globalThis.fetch,
    async () => async () => {},
  )
  assert.equal(
    (await runtime.startJob(consent).run('searxng', request)).status,
    'complete',
  )
  assert.deepEqual(observed, {
    method: 'POST',
    path: '/search',
    type: 'application/x-www-form-urlencoded;charset=UTF-8',
    query: request.query,
    authorization: undefined,
  })
})

test('SearXNG preserves empty and partial coverage while dropping invalid result links', async () => {
  const payloads = [
    { results: [], unresponsive_engines: [] },
    { results: [], unresponsive_engines: [['mojeek', 'failed']] },
    {
      results: [
        { url: 'mailto:operator@example.test' },
        { url: 'https://user:pass@research.example.test/coast' },
        { url: 'https://docs.example.test/coast' },
      ],
    },
  ]
  for (const [index, payload] of payloads.entries()) {
    const { runtime } = fixture(() => Response.json(payload))
    const result = await runtime.startJob(consent).run('searxng', request)
    assert.equal(result.status, index === 0 ? 'complete' : 'partial')
    assert.equal(result.candidates.length, index === 2 ? 1 : 0)
    assert.equal(result.upstream.returnedResults, payload.results.length)
    if (index === 2) {
      assert.equal(
        result.candidates[0].canonicalUrl,
        'https://docs.example.test/coast',
      )
      assert.equal(result.upstream.unresponsiveEngines, undefined)
    }
  }
})

test('disabled JSON, malformed responses, redirects and provider failures produce unavailable coverage', async () => {
  for (const [respond, status] of [
    [() => new Response('Forbidden', { status: 403 }), 403],
    [
      () =>
        new Response('<html>Search page</html>', {
          headers: { 'Content-Type': 'text/html' },
        }),
      200,
    ],
    [
      () =>
        new Response('{', { headers: { 'Content-Type': 'application/json' } }),
      200,
    ],
    [() => Response.json({ results: 'malformed' }), 200],
    [
      () =>
        new Response('oversized', {
          headers: {
            'Content-Type': 'application/json',
            'Content-Length': '1048577',
          },
        }),
      200,
    ],
    [
      () =>
        new Response(null, {
          status: 302,
          headers: { Location: 'https://other.example.test' },
        }),
      302,
    ],
    [() => new Response(null, { status: 503 }), 503],
    [
      () => {
        throw new Error('Provider transport failed')
      },
      undefined,
    ],
  ]) {
    const { runtime, calls } = fixture(respond)
    const outcome = await runtime.startJob(consent).run('searxng', request)
    assert.equal(outcome.status, 'unavailable')
    assert.equal(outcome.httpStatus, status)
    assert.equal(outcome.requestsSent, 1)
    assert.deepEqual(outcome.candidates, [])
    assert.equal(calls.length, 1)
  }
})

test('SearXNG distinguishes rejected inputs, exhausted job budgets and shared quota limits', async () => {
  const { runtime, calls, reservations } = fixture(
    () => Response.json({ results: [] }),
    { ...flags, TEXTORA_DISCOVERY_REQUESTS_PER_PROVIDER: '1' },
  )
  const job = runtime.startJob(consent)
  for (const query of [
    '!engine coastal wetlands',
    ':en coastal wetlands',
    'é'.repeat(129),
  ]) {
    const outcome = await job.run('searxng', { ...request, query })
    assert.equal(outcome.status, 'invalid-input')
    assert.equal(outcome.requestsSent, 0)
  }
  assert.deepEqual(reservations, [])
  assert.equal((await job.run('searxng', request)).status, 'complete')
  const exhausted = await job.run('searxng', request)
  assert.equal(exhausted.status, 'budget-exhausted')
  assert.equal(exhausted.requestsSent, 0)
  assert.equal(calls.length, 1)
  const paced = fixture(
    () => assert.fail('Unexpected request'),
    flags,
    () => false,
  )
  const limited = await paced.runtime.startJob(consent).run('searxng', request)
  assert.equal(limited.status, 'limited')
  assert.equal(limited.requestsSent, 0)
  assert.deepEqual(paced.calls, [])
})

test('SearXNG passes Retry-After to the shared cooldown and discards cancelled results', async () => {
  const limited = fixture(
    () => new Response(null, { status: 429, headers: { 'Retry-After': '5' } }),
  )
  const outcome = await limited.runtime
    .startJob(consent)
    .run('searxng', request)
  assert.equal(outcome.status, 'limited')
  assert.equal(outcome.retryAfterMs, 5000)
  assert.deepEqual(limited.settlements, [[0, 5000]])
  let dispatched
  const started = new Promise((resolve) => {
    dispatched = resolve
  })
  const cancelled = fixture(async (_url, { signal }) => {
    dispatched()
    await setTimeout(5000, undefined, { signal })
    return Response.json(results)
  })
  const controller = new AbortController()
  const pending = cancelled.runtime
    .startJob({ ...consent, signal: controller.signal })
    .run('searxng', request)
  await started
  controller.abort()
  const result = await pending
  assert.equal(result.status, 'cancelled')
  assert.equal(result.requestsSent, 1)
  assert.deepEqual(result.candidates, [])
  assert.equal(result.upstream, undefined)
})
