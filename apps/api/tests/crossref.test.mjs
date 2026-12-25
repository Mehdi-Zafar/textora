import assert from 'node:assert/strict'
import { Buffer } from 'node:buffer'
import { createHash } from 'node:crypto'
import { ReadableStream } from 'node:stream/web'
import test from 'node:test'
import { createDiscoveryRuntime } from '@textora/api/discovery-runtime'
import { loadConfig } from '../dist/config.js'
import { createCrossrefProvider } from '../dist/crossref.js'
import { createDiscoveryService } from '../dist/discovery.js'
import { normalizeDoi } from '../dist/doi.js'

const { Response } = globalThis

const config = loadConfig({
  TEXTORA_CONNECTED_DISCOVERY: 'true',
  TEXTORA_CROSSREF_ENABLED: 'true',
}).discovery
const consent = {
  hasConsent: (id, operation) =>
    id === 'crossref' && operation === 'doi-lookup',
}
const lookup = {
  operation: 'doi-lookup',
  doi: 'https://doi.org/10.1234/MarsH%2F2026',
}
const doi = '10.1234/marsh/2026'
const metadataUrl = 'https://api.crossref.org/v1/works/10.1234/marsh%2F2026'
const record = {
  status: 'ok',
  'message-type': 'work',
  message: {
    DOI: '10.1234/MARSH/2026',
    title: ['  Salt <i>marsh</i> ecology\n and restoration '],
    author: [
      { given: 'Élise', family: 'Sato' },
      { name: 'Estuary Research Group' },
      null,
    ],
    published: { 'date-parts': [[2026, 1, 9]] },
    issued: { 'date-parts': [[2025]] },
    URL: 'https://publisher.example.test/legacy',
    abstract: '<jats:p>Abstract is outside the lookup profile.</jats:p>',
    link: [
      { URL: 'javascript:alert(1)', 'content-type': 'application/pdf' },
      {
        URL: 'https://publisher.example.test/paper.pdf',
        'content-type': 'application/pdf',
      },
    ],
    license: [
      { URL: 'https://creativecommons.org/licenses/by/4.0/' },
      { URL: 'https://creativecommons.org/licenses/by/4.0/' },
      { URL: 'https://user:secret@example.test/not-a-license' },
    ],
  },
}

function createFixture(fetcher) {
  let tick = 0
  const adapter = createCrossrefProvider({ fetcher, now: () => tick })
  const service = createDiscoveryService(config, [adapter])
  return {
    service,
    advance: (ms) => {
      tick += ms
    },
  }
}

test('DOI normalization handles case, legacy resolver URLs and percent encoding', () => {
  for (const input of [
    '  DOI: 10.1234/MaRsH/2026 ',
    lookup.doi,
    'http://dx.doi.org/10.1234/MARSH/2026?tracking=1#note',
  ]) {
    assert.equal(normalizeDoi(input), doi)
  }
  assert.equal(normalizeDoi('doi:10.1234.5/ÉVOCATION?'), '10.1234.5/Évocation?')
  assert.equal(normalizeDoi('10.1234/percent%2F'), '10.1234/percent%2f')
  for (const value of [
    'https://publisher.example.test/10.1234/marsh',
    'https://doi.org@example.test/10.1234/marsh',
    'https://doi.org/10.1234/%ZZ',
    '10.1234/',
    '10.1234/a b',
    '10.1234/\ud800',
    '10.1234/' + 'a'.repeat(512),
  ]) {
    assert.equal(normalizeDoi(value), undefined)
  }
})

test('Crossref records the normalized publication and a fingerprint of the DOI response', async () => {
  let calls = 0
  const runtime = createDiscoveryRuntime(
    {
      ...config,
      crossref: { enabled: true, mailto: 'ops+textora@example.test' },
    },
    async (url, options) => {
      calls++
      assert.equal(
        url.href,
        `${metadataUrl}?mailto=ops%2Btextora%40example.test`,
      )
      assert.equal(options.method, 'GET')
      assert.equal(options.redirect, 'error')
      assert.equal(options.signal.aborted, false)
      assert.equal(options.body, undefined)
      assert.deepEqual(Object.keys(options.headers).sort(), [
        'Accept',
        'User-Agent',
      ])
      return Response.json(record)
    },
  )
  const result = await runtime.startJob(consent).run('crossref', lookup)
  const { candidates, ...coverage } = result
  assert.deepEqual(coverage, {
    provider: 'crossref',
    operation: 'doi-lookup',
    status: 'complete',
    requestsSent: 1,
    httpStatus: 200,
  })
  assert.equal(candidates.length, 1)
  const [{ evidence, ...candidate }] = candidates
  assert.deepEqual(candidate, {
    title: 'Salt marsh ecology and restoration',
    authors: ['Élise Sato', 'Estuary Research Group'],
    year: 2026,
    doi,
    canonicalUrl: 'https://doi.org/10.1234/marsh%2F2026',
    fullTextUrl: 'https://publisher.example.test/paper.pdf',
    retrievalStatus: 'not-attempted',
    access: 'unknown',
    rights: 'unverified',
    licenseUrls: ['https://creativecommons.org/licenses/by/4.0/'],
  })
  const { observedAt, ...provenance } = evidence
  assert.equal(new Date(observedAt).toISOString(), observedAt)
  assert.deepEqual(provenance, {
    provider: 'crossref',
    identifier: doi,
    profile: 'crossref-work-v1',
    metadataUrl,
    responseSha256: createHash('sha256')
      .update(JSON.stringify(record))
      .digest('hex'),
  })
  assert.equal(calls, 1)
})

test('a sparse matching record resolves and invalid input never consumes a request', async () => {
  const runtime = createDiscoveryRuntime(config, async (url) => {
    assert.equal(url.href, metadataUrl)
    return Response.json({
      ...record,
      message: { DOI: doi, created: { 'date-parts': [[2010]] } },
    })
  })
  const job = runtime.startJob(consent)
  const invalid = await job.run('crossref', { ...lookup, doi: 'not a DOI' })
  assert.equal(invalid.status, 'invalid-input')
  assert.equal(invalid.requestsSent, 0)
  const { status, candidates } = await job.run('crossref', lookup)
  assert.equal(status, 'complete')
  assert.equal(candidates[0].title, undefined)
  assert.equal(candidates[0].year, undefined)
  assert.deepEqual(candidates[0].authors, [])
})

test('Crossref restricts requests to its fixed origin and does not request candidate URLs', async () => {
  const runtime = createDiscoveryRuntime(config, async (url) => {
    assert.equal(url.origin, 'https://api.crossref.org')
    assert.equal(url.pathname, '/v1/works/10.1234/%3F%23%2F%C3%89')
    assert.equal(url.search, '')
    return new Response(null, { status: 404 })
  })
  const result = await runtime
    .startJob(consent)
    .run('crossref', { ...lookup, doi: '10.1234/?#/É' })
  assert.equal(result.status, 'unresolved')
  assert.equal(result.httpStatus, 404)
  assert.deepEqual(result.candidates, [])
})

test('Crossref distinguishes unresolved records, bad responses, redirects and transport errors', async () => {
  for (const [status, responder] of [
    ['unresolved', () => new Response('missing', { status: 404 })],
    ['unavailable', () => new Response(null, { status: 503 })],
    [
      'unavailable',
      () =>
        new Response(null, {
          status: 302,
          headers: { Location: 'https://publisher.example.test' },
        }),
    ],
    [
      'unavailable',
      () =>
        new Response('{', { headers: { 'Content-Type': 'application/json' } }),
    ],
    ['unavailable', () => new Response('not json')],
    [
      'unavailable',
      () => Response.json({ ...record, message: { DOI: '10.1234/another' } }),
    ],
    [
      'unavailable',
      () => Response.json({ status: 'ok', message: { DOI: doi } }),
    ],
    [
      'unavailable',
      () => {
        throw new Error('private transport details')
      },
    ],
  ]) {
    let calls = 0
    const runtime = createDiscoveryRuntime(config, async () => {
      calls++
      return responder()
    })
    const result = await runtime.startJob(consent).run('crossref', lookup)
    assert.equal(result.status, status)
    assert.equal(result.requestsSent, 1)
    assert.deepEqual(result.candidates, [])
    assert.equal(calls, 1)
  }
})

test('Crossref stops oversized reads using both declared and streamed byte limits', async () => {
  let cancelled = 0
  for (const headers of [{}, { 'Content-Length': String(1024 * 1024 + 1) }]) {
    const runtime = createDiscoveryRuntime(config, async () => {
      const body = new ReadableStream({
        start(controller) {
          controller.enqueue(Buffer.alloc(1024 * 1024 + 1))
        },
        cancel() {
          cancelled++
        },
      })
      return new Response(body, {
        headers: { ...headers, 'Content-Type': 'application/json' },
      })
    })
    const result = await runtime.startJob(consent).run('crossref', lookup)
    assert.equal(result.status, 'unavailable')
    assert.equal(result.httpStatus, 200)
    assert.deepEqual(result.candidates, [])
  }
  assert.equal(cancelled, 2)
})

test('Crossref limits concurrency across jobs and only slows down for advertised pacing', async () => {
  let calls = 0
  let release
  const hold = new Promise((resolve) => {
    release = resolve
  })
  const { service, advance } = createFixture(async () => {
    calls++
    await hold
    return Response.json(record, {
      headers: { 'x-rate-limit-limit': '2', 'x-rate-limit-interval': '5s' },
    })
  })
  const firstJob = service.startJob(consent)
  const otherJob = service.startJob(consent)
  const pending = firstJob.run('crossref', lookup)
  advance(1000)
  const concurrent = await otherJob.run('crossref', lookup)
  assert.equal(concurrent.status, 'limited')
  assert.equal(concurrent.requestsSent, 0)
  release()
  assert.equal((await pending).status, 'complete')
  advance(1499)
  assert.equal((await otherJob.run('crossref', lookup)).status, 'limited')
  advance(1)
  assert.equal((await otherJob.run('crossref', lookup)).status, 'complete')
  assert.equal(calls, 2)
})

test('Crossref honors Retry-After and backs off on 429 without retrying automatically', async () => {
  for (const [httpStatus, retryAfter, delay] of [
    [429, '4', 4000],
    [429, undefined, 60_000],
    [503, '2', 2000],
  ]) {
    let calls = 0
    const { service, advance } = createFixture(async () => {
      if (++calls > 1) return Response.json(record)
      return new Response(null, {
        status: httpStatus,
        headers: retryAfter ? { 'Retry-After': retryAfter } : {},
      })
    })
    const job = service.startJob(consent)
    const first = await job.run('crossref', lookup)
    assert.equal(first.status, httpStatus === 429 ? 'limited' : 'unavailable')
    assert.equal(first.retryAfterMs, delay)
    assert.equal(first.httpStatus, httpStatus)
    assert.equal(first.requestsSent, 1)
    advance(delay - 1)
    const paused = await job.run('crossref', lookup)
    assert.equal(paused.status, 'limited')
    assert.equal(paused.requestsSent, 0)
    assert.equal(calls, 1)
    advance(1)
    assert.equal((await job.run('crossref', lookup)).status, 'complete')
    assert.equal(calls, 2)
  }
})

test('Crossref uses the baseline free-pool interval and pauses on an unexplained block', async () => {
  let calls = 0
  const { service, advance } = createFixture(async () => {
    calls++
    return calls === 1
      ? Response.json(record)
      : new Response(null, { status: 403 })
  })
  const job = service.startJob(consent)
  assert.equal((await job.run('crossref', lookup)).status, 'complete')
  advance(999)
  assert.equal((await job.run('crossref', lookup)).requestsSent, 0)
  advance(1)
  assert.equal((await job.run('crossref', lookup)).httpStatus, 403)
  advance(100_000)
  const paused = await service.startJob(consent).run('crossref', lookup)
  assert.equal(paused.status, 'limited')
  assert.equal(paused.requestsSent, 0)
  assert.equal(calls, 2)
})

test('Crossref honors an HTTP-date Retry-After', async (context) => {
  const wallTime = Date.UTC(2026, 0, 1)
  context.mock.method(Date, 'now', () => wallTime)
  const { service } = createFixture(
    async () =>
      new Response(null, {
        status: 429,
        headers: { 'Retry-After': new Date(wallTime + 5000).toUTCString() },
      }),
  )
  const result = await service.startJob(consent).run('crossref', lookup)
  assert.equal(result.status, 'limited')
  assert.equal(result.retryAfterMs, 5000)
})
