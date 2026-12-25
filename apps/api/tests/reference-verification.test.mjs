import assert from 'node:assert/strict'
import test from 'node:test'
import { createCrossrefProvider } from '../dist/crossref.js'
import { createDiscoveryService } from '../dist/discovery.js'
import {
  localVerification,
  providerVerification,
  referenceClaim,
} from '../dist/reference-verification.js'

const { Response } = globalThis
const doi = '10.1234/moon(4)'
const apa = {
  kind: 'author-year',
  authors: ['Reed', 'de Léon'],
  year: '2024',
  etAl: false,
}
const ieee = { kind: 'numbered', first: 1, last: 1 }
const entry =
  'Reed, M., & de Léon, T. (2024). Sea levels across the islands. Journal of Tides. https://doi.org/10.1234/moon%284%29'
const providerAuthors = [
  { given: 'Mina', family: 'Reed' },
  { given: 'Tomas', family: 'de Le\u0301on' },
]

async function lookup(message, status = 200) {
  const provider = createCrossrefProvider({
    fetcher: async () =>
      status === 200
        ? Response.json({
            status: 'ok',
            'message-type': 'work',
            message: { DOI: doi, ...message },
          })
        : new Response(null, { status, headers: { 'Retry-After': '5' } }),
  })
  const service = createDiscoveryService(
    {
      enabled: true,
      limits: {
        requestsPerProvider: 1,
        candidatesPerRequest: 1,
        timeoutMs: 1000,
      },
    },
    [provider],
  )
  return service
    .startJob({ hasConsent: () => true })
    .run('crossref', { operation: 'doi-lookup', doi })
}

test('extracts common bibliography DOI forms and declines absent, ambiguous and oversized entries', () => {
  const expected = {
    doi,
    reason: 'no-doi',
    title: 'Sea levels across the islands.',
    authors: ['Reed', 'de Léon'],
  }
  assert.deepEqual(referenceClaim(entry, apa), expected)
  for (const identifier of [
    '(DOI: 10.1234/moon(4)).',
    '10.1234/MOON(4);',
    'http://dx.doi.org/10.1234/moon%284%29?tracking=unused',
    '10.1234/moon(4) doi:10.1234/moon(4)',
  ]) {
    assert.equal(referenceClaim(identifier, null).doi, doi)
  }
  const multiple = referenceClaim(`${entry} DOI:10.1234/another`, apa)
  assert.equal(multiple.doi, null)
  assert.equal(multiple.reason, 'ambiguous-doi')
  assert.equal(
    referenceClaim('https://elsewhere.test/10.1234/moon(4)', null).doi,
    null,
  )
  assert.equal(
    referenceClaim(' A'.repeat(2100) + entry, apa).reason,
    'entry-limit',
  )
})

test('APA verification compares ordered family names and titles against observed Crossref metadata', async () => {
  const verification = providerVerification(
    referenceClaim(entry, apa),
    await lookup({
      title: ['Sea <i>Levels</i> Across the Islands'],
      author: providerAuthors,
      published: { 'date-parts': [[2024]] },
    }),
  )
  assert.equal(verification.status, 'verified')
  assert.equal(verification.title.status, 'match')
  assert.equal(verification.authors.status, 'match')
  assert.deepEqual(verification.evidence.authors, [
    'Mina Reed',
    'Tomas de Le\u0301on',
  ])
  assert.equal(verification.evidence.year, 2024)
  assert.equal(
    verification.evidence.metadataUrl,
    `https://api.crossref.org/v1/works/${doi}`,
  )
  assert.match(verification.evidence.responseSha256, /^[a-f\d]{64}$/u)
})

test('IEEE verification reports independent title and author discrepancies', async () => {
  const claim = referenceClaim(
    '[1] M. Reed and T. de Léon, “Sea levels across the islands,” Journal of Tides. doi:10.1234/moon(4).',
    ieee,
  )
  assert.equal(claim.title, 'Sea levels across the islands,')
  assert.deepEqual(claim.authors, apa.authors)
  const result = providerVerification(
    claim,
    await lookup({
      title: ['Ice levels across the islands'],
      author: providerAuthors.toReversed(),
    }),
  )
  assert.equal(result.status, 'mismatch')
  assert.equal(result.title.status, 'mismatch')
  assert.equal(result.authors.status, 'mismatch')
  assert.equal(result.evidence.identifier, doi)
})

test('incomplete provider metadata and unparseable local fields preserve unresolved outcomes', async () => {
  const provider = await lookup({
    title: ['Sea levels across the islands'],
    author: [providerAuthors[0], { given: 'Tomas' }],
  })
  const result = providerVerification(referenceClaim(entry, apa), provider)
  assert.equal(result.status, 'unresolved')
  assert.equal(result.reason, 'incomplete-metadata')
  assert.equal(result.title.status, 'match')
  assert.equal(result.authors.status, 'unresolved')
  assert.equal(result.evidence.title, 'Sea levels across the islands')
  assert.equal(
    providerVerification(referenceClaim('doi: 10.1234/moon(4)', null), provider)
      .status,
    'unresolved',
  )
})

test('unresolved DOI, disabled provider, throttling and transport failure stay distinguishable', async () => {
  const claim = referenceClaim(entry, apa)
  const missing = providerVerification(claim, await lookup({}, 404))
  assert.equal(missing.status, 'unresolved')
  assert.equal(missing.reason, 'doi-not-found')
  assert.equal(missing.lookup.httpStatus, 404)
  assert.equal(missing.evidence, null)
  const throttled = providerVerification(claim, await lookup({}, 429))
  assert.equal(throttled.status, 'unavailable')
  assert.equal(throttled.lookup.status, 'limited')
  assert.ok(throttled.lookup.retryAfterMs > 0)
  const failed = providerVerification(claim, await lookup({}, 503))
  assert.equal(failed.status, 'unavailable')
  assert.equal(failed.lookup.httpStatus, 503)
  assert.equal(failed.evidence, null)
  assert.equal(localVerification('disabled').status, 'unavailable')
  assert.equal(localVerification().status, 'not-checked')
})
