import assert from 'node:assert/strict'
import { Buffer } from 'node:buffer'
import { createHash } from 'node:crypto'
import { readFileSync } from 'node:fs'
import test from 'node:test'
import { URL } from 'node:url'
import { loadConfig } from '../dist/config.js'
import { createDiscoveryRuntime } from '../dist/discovery-runtime.js'
import { createDiscoveryService } from '../dist/discovery.js'
import {
  permittedArticle,
  retrieveEuropePmcArticle,
} from '../dist/europe-pmc.js'
import { metadataSearch } from '../dist/metadata-search.js'

const { AbortController, Response } = globalThis
const config = loadConfig({
  TEXTORA_CONNECTED_DISCOVERY: 'true',
  TEXTORA_EUROPE_PMC_ENABLED: 'true',
}).discovery
const search = { operation: 'search', query: 'sheltered coastal wetlands' }
const consent = {
  hasConsent: (provider, operation) =>
    provider === 'europe-pmc' && operation === 'search',
}
const endpoint = 'https://www.ebi.ac.uk/europepmc/webservices/rest'
const articleUrl =
  'https://eutils.ncbi.nlm.nih.gov/entrez/eutils/efetch.fcgi?db=pmc&id=123456&retmode=xml&tool=textora'
const fixtureXml = readFileSync(
  new URL(
    '../../../tests/fixtures/documents/europe-pmc-article.xml',
    import.meta.url,
  ),
)
const record = {
  source: 'MED',
  id: '8001',
  pmcid: 'PMC123456',
  title: 'Sheltered <i>coastal</i> wetlands',
  authorString: 'River A, Stone B',
  pubYear: '2026',
  doi: 'https://doi.org/10.1234/Wetlands',
  isOpenAccess: 'Y',
  inEPMC: 'Y',
  license: 'CC BY',
  abstractText: 'An abstract is not an article body.',
}
const parsed = {
  status: 'ready',
  profile: 'textora-extraction-v1',
  articleId: 'PMC123456',
  articleLicense: 'https://creativecommons.org/licenses/by/3.0/',
  text: 'Field notes 📚 describe sheltered coastal wetlands.',
}

function fixture(respond, candidateLimit = 10) {
  const attempts = []
  const settlements = []
  const provider = metadataSearch('europe-pmc', {
    fetcher: async (url, options) => {
      attempts.push({ url, options })
      return respond()
    },
    quota: async (id, ceiling, charge) => {
      assert.deepEqual([id, ceiling, charge], ['europe-pmc', 0, 0])
      return async (amount, delay) => {
        settlements.push([amount, delay])
      }
    },
  })
  const service = createDiscoveryService(
    {
      ...config,
      limits: { ...config.limits, candidatesPerRequest: candidateLimit },
    },
    [provider],
  )
  return { attempts, settlements, startJob: service.startJob }
}

const resultList = (...rows) => Response.json({ resultList: { result: rows } })
async function candidateFor(item = record) {
  const { startJob } = fixture(() => resultList(item))
  const outcome = await startJob(consent).run('europe-pmc', search)
  assert.equal(outcome.status, 'complete')
  return outcome.candidates[0]
}

test('Europe PMC requires an explicit provider opt-in and job consent', async () => {
  const runtime = createDiscoveryRuntime(
    { ...config, europePmc: false },
    async () => assert.fail('Live provider transport was called'),
    async () => assert.fail('A live request was reserved'),
  )
  const result = await runtime.startJob(consent).run('europe-pmc', search)
  assert.equal(result.status, 'disabled')
  assert.equal(result.requestsSent, 0)
  const optedIn = createDiscoveryRuntime(
    config,
    async () => resultList(record),
    async () => async () => {},
  )
  assert.equal(
    (await optedIn.startJob().run('europe-pmc', search)).status,
    'consent-required',
  )
  assert.equal(
    (await optedIn.startJob(consent).run('europe-pmc', search)).status,
    'complete',
  )
})

test('Europe PMC fixture search enforces consent and records a bounded, normalized candidate', async () => {
  const { startJob, attempts } = fixture(
    () => resultList(record, { ...record, pmcid: 'PMC123457' }),
    1,
  )
  assert.equal(
    (await startJob().run('europe-pmc', search)).status,
    'consent-required',
  )
  assert.equal(attempts.length, 0)
  const result = await startJob(consent).run('europe-pmc', search)
  assert.equal(result.status, 'complete')
  assert.equal(result.requestsSent, 1)
  assert.equal(result.candidates.length, 1)
  assert.equal(attempts.length, 1)
  const [{ url, options }] = attempts
  assert.equal(url.origin + url.pathname, `${endpoint}/search`)
  assert.deepEqual(Object.fromEntries(url.searchParams), {
    query: '"sheltered coastal wetlands" OPEN_ACCESS:Y',
    format: 'json',
    resultType: 'core',
    pageSize: '1',
  })
  assert.equal(options.redirect, 'error')
  assert.equal(options.headers.Authorization, undefined)
  const [{ evidence, ...metadata }] = result.candidates
  assert.deepEqual(metadata, {
    title: 'Sheltered coastal wetlands',
    doi: '10.1234/wetlands',
    year: 2026,
    authors: ['River A', 'Stone B'],
    canonicalUrl: 'https://europepmc.org/articles/PMC123456',
    access: 'open',
    reportedLicenseFamily: 'CC-BY',
    licenseUrls: [],
    fullTextUrl: articleUrl,
    retrievalStatus: 'not-attempted',
    rights: 'unverified',
  })
  assert.equal(evidence.metadataUrl, `${endpoint}/search`)
  assert.equal(evidence.identifier, 'PMC123456')
  assert.match(evidence.responseSha256, /^[a-f0-9]{64}$/u)
})

test('missing rights or provider-hosted full text leaves records as metadata only', async () => {
  for (const change of [
    { license: undefined },
    { license: 'cc by-nc' },
    { isOpenAccess: 'N' },
    { inEPMC: 'N' },
    { inEPMC: undefined },
    { pmcid: 'https://publisher.example.test/PMC123456' },
  ]) {
    const candidate = await candidateFor({
      ...record,
      ...change,
      fullTextUrlList: { fullTextUrl: [{ url: articleUrl }] },
    })
    assert.equal(candidate.fullTextUrl, undefined)
    assert.equal(permittedArticle(candidate), undefined)
    const outcome = await retrieveEuropePmcArticle(
      candidate,
      async () =>
        assert.fail('Metadata-only records cannot dispatch retrieval'),
      async () =>
        assert.fail('Metadata-only records cannot reach the extractor'),
      new AbortController().signal,
    )
    assert.deepEqual(outcome, { status: 'metadata-only' })
  }
})

test('Europe PMC records malformed results and HTTP failures as coverage', async () => {
  const partial = fixture(() => resultList(record, { pmcid: false }))
  const result = await partial.startJob(consent).run('europe-pmc', search)
  assert.equal(result.status, 'partial')
  assert.equal(result.candidates.length, 1)
  for (const [respond, expected, cooldown] of [
    [() => Response.json({ resultList: {} }), 'unavailable', 0],
    [() => new Response('malformed'), 'unavailable', 0],
    [() => new Response(null, { status: 503 }), 'unavailable', 1000],
    [
      () =>
        new Response(null, { status: 429, headers: { 'Retry-After': '4' } }),
      'limited',
      4000,
    ],
  ]) {
    const { startJob, settlements } = fixture(respond)
    const outcome = await startJob(consent).run('europe-pmc', search)
    assert.equal(outcome.status, expected)
    assert.deepEqual(outcome.candidates, [])
    assert.deepEqual(settlements, [[0, cooldown]])
  }
})

test('Europe PMC retrieval accepts only the selected article with matching XML rights', async () => {
  const candidate = await candidateFor()
  const signal = new AbortController().signal
  const outcome = await retrieveEuropePmcArticle(
    candidate,
    async (url, allows, deadline) => {
      assert.equal(url, articleUrl)
      assert.equal(deadline, signal)
      assert.equal(allows(new URL(articleUrl)), true)
      assert.equal(
        allows(new URL(articleUrl.replace('123456', '123457'))),
        false,
      )
      assert.equal(
        allows(new URL('https://publisher.example.test/article')),
        false,
      )
      return fixtureXml
    },
    async (type, bytes, deadline) => {
      assert.equal(type, 'application/vnd.textora.jats+xml')
      assert.equal(bytes, fixtureXml)
      assert.equal(deadline, signal)
      return parsed
    },
    signal,
  )
  assert.equal(outcome.status, 'retrieved')
  assert.equal(outcome.source.license, parsed.articleLicense)
  assert.equal(outcome.source.text, parsed.text)
  assert.equal(
    outcome.source.contentSha256,
    createHash('sha256').update(fixtureXml).digest('hex'),
  )
})

test('Europe PMC withholds unavailable, invalid, mismatched and cancelled article evidence', async () => {
  const candidate = await candidateFor()
  const loadArticle = async () => fixtureXml
  const signal = new AbortController().signal
  for (const [loader, extract, expected] of [
    [
      async () => {
        throw new Error('Unavailable article')
      },
      async () => assert.fail(),
      'unavailable',
    ],
    [async () => Buffer.alloc(0), async () => assert.fail(), 'unavailable'],
    [async () => Buffer.alloc(2_097_153), async () => assert.fail(), 'invalid'],
    [loadArticle, async () => ({ status: 'invalid' }), 'invalid'],
    [loadArticle, async () => ({ status: 'empty' }), 'unavailable'],
    [
      loadArticle,
      async () => ({ ...parsed, articleId: 'PMC123457' }),
      'invalid',
    ],
    [
      loadArticle,
      async () => ({
        ...parsed,
        articleLicense: 'https://creativecommons.org/publicdomain/zero/1.0/',
      }),
      'invalid',
    ],
  ]) {
    assert.deepEqual(
      await retrieveEuropePmcArticle(candidate, loader, extract, signal),
      { status: expected },
    )
  }
  const explicit = await candidateFor({
    ...record,
    license: 'https://creativecommons.org/licenses/by/4.0/',
  })
  const mismatch = await retrieveEuropePmcArticle(
    explicit,
    loadArticle,
    async () => parsed,
    signal,
  )
  assert.deepEqual(mismatch, { status: 'invalid' })
  const controller = new AbortController()
  const cancelled = await retrieveEuropePmcArticle(
    candidate,
    async () => {
      controller.abort()
      return fixtureXml
    },
    async () => assert.fail('Cancelled results cannot reach extraction'),
    controller.signal,
  )
  assert.deepEqual(cancelled, { status: 'timed-out' })
})
