import assert from 'node:assert/strict'
import { Buffer } from 'node:buffer'
import { readFile } from 'node:fs/promises'
import { URL } from 'node:url'
import { Router } from 'express'
import request from 'supertest'
import {
  fixtureComparison,
  fixtureExtraction,
} from '../../../tests/fixtures/analysis-worker.mjs'
import { analysisRoutes } from '../../api/dist/analysis-routes.js'
import { createApp } from '../../api/dist/app.js'
import { authRoutes } from '../../api/dist/auth.js'
import { loadConfig } from '../../api/dist/config.js'
import { connectedAnalysis } from '../../api/dist/connected-analysis.js'
import { connectDatabase } from '../../api/dist/database.js'
import { sha256 } from '../../api/dist/hash.js'
import { processDelivery } from '../../api/dist/local-analysis.js'
import { createLogger } from '../../api/dist/logger.js'
import { signedIn } from './jobs.integration.mjs'

const { Response } = globalThis

const origin = 'http://127.0.0.1:5173'
const path = '/v1/analysis-jobs'
const phrase = 'describe sheltered coastal wetlands'
const passage = `Field notes 📚 ${phrase}`
const text = `Private memo. ${passage}. “quoted observations here”.\n\nReferences\nbibliography entry marker`
const article = await readFile(
  new URL(
    '../../../tests/fixtures/documents/europe-pmc-article.xml',
    import.meta.url,
  ),
  'utf8',
)
const candidate = {
  pmcid: 'PMC123456',
  doi: '10.5555/coastal.fixture',
  title: 'Sheltered coastal wetlands',
  isOpenAccess: 'Y',
  inEPMC: 'Y',
  license: 'cc by',
  authorString: 'River A, Vale B',
}

export async function verifyConnected(t, databaseUrl) {
  const db = connectDatabase(databaseUrl)
  t.after(() => db.$disconnect())
  const config = loadConfig({
    TEXTORA_CONNECTED_DISCOVERY: 'true',
    TEXTORA_EUROPE_PMC_ENABLED: 'true',
    TEXTORA_SEARXNG_URL: 'https://search.example.test',
  }).discovery
  const providers = ['europe-pmc', 'searxng']
  const api = request(
    createApp(
      createLogger('silent'),
      Router()
        .use('/v1/auth', await authRoutes(db, origin))
        .use(path, analysisRoutes(db, origin, true, providers)),
    ),
  )
  const owner = await signedIn(api, 'connected-owner')
  const visitor = await signedIn(api, 'connected-visitor')
  const post = (resource = path, cookie = owner.cookie) =>
    api.post(resource).set('Cookie', cookie).set('Origin', origin)
  const get = (resource, cookie = owner.cookie) =>
    api.get(resource).set('Cookie', cookie)
  async function selection(input) {
    const extracted = await fixtureExtraction('text/plain', Buffer.from(input))
    assert.equal(extracted.status, 'ready')
    const document = await db.document.create({
      data: {
        ownerId: owner.id,
        state: 'READY',
        title: 'Connected fixture',
        versions: {
          create: {
            number: 1,
            mediaType: 'text/plain',
            sizeBytes: Buffer.byteLength(input),
            sha256: sha256(input),
            extraction: {
              create: {
                profile: extracted.profile,
                status: 'ready',
                result: extracted,
              },
            },
          },
        },
      },
      include: { versions: true },
    })
    return { documentId: document.id, versionId: document.versions[0].id }
  }
  const target = await selection(text)
  const connected = { consent: true, phrase, providers }
  const searches = []
  const downloads = []
  let now = Date.now() + 10_000
  let records = [
    candidate,
    {
      ...candidate,
      pmcid: 'PMC123458',
      doi: 'https://doi.org/10.5555/COASTAL.FIXTURE',
    },
    { ...candidate, doi: '10.5555/same-target' },
    { ...candidate, pmcid: 'PMC123457', doi: '10.5555/same-text' },
    {
      ...candidate,
      pmcid: 'PMC123459',
      doi: '10.5555/no-rights',
      license: 'cc by nc',
    },
  ]
  let cancelAtSearch
  const discover = connectedAnalysis(db, config, fixtureExtraction, {
    now: () => now,
    async fetcher(input, init) {
      const url = new URL(input)
      searches.push(url)
      assert.equal(init.redirect, 'error')
      assert.ok(
        !url.href.includes('Private') && !url.href.includes('bibliography'),
      )
      if (cancelAtSearch) await cancelAtSearch()
      if (url.hostname === 'search.example.test') {
        assert.equal(init.body.get('q'), phrase)
        return new Response(null, {
          status: 429,
          headers: { 'Retry-After': '4' },
        })
      }
      assert.equal(url.hostname, 'www.ebi.ac.uk')
      assert.equal(url.searchParams.get('query'), `"${phrase}" OPEN_ACCESS:Y`)
      return Response.json({
        hitCount: records.length,
        resultList: { result: records },
      })
    },
    async retrieve(input, allowed, signal) {
      signal.throwIfAborted()
      assert.ok(allowed(new URL(input)))
      const url = new URL(input)
      assert.equal(url.hostname, 'eutils.ncbi.nlm.nih.gov')
      assert.equal(url.pathname, '/entrez/eutils/efetch.fcgi')
      const id = url.searchParams.get('id')
      assert.ok(id === '123456' || id === '123457')
      downloads.push(`PMC${id}`)
      return Buffer.from(article.replace('123456', id))
    },
  })
  const create = async (settings = connected) =>
    (
      await post()
        .send({ ...target, connected: settings })
        .expect(202)
    ).body.jobId
  const deliver = (id) =>
    processDelivery(
      db,
      fixtureComparison,
      { id, generation: 0 },
      () => false,
      discover,
    )
  const report = async (id) =>
    (await get(`${path}/${id}/report`).expect(200)).body
  function findOutcome(saved, id) {
    return saved.connected.sources.find(({ url }) => url.endsWith(id))?.status
  }

  await t.test(
    'consent binds an eligible phrase to its owned version',
    async () => {
      await api.get(`${path}/providers`).expect(401)
      assert.deepEqual((await get(`${path}/providers`).expect(200)).body, {
        providers,
      })
      await post().send(target).expect(400)
      await post()
        .send({ ...target, connected: { ...connected, consent: false } })
        .expect(400)
      await post()
        .send({
          ...target,
          connected: { ...connected, phrase: 'unrelated phrase here' },
        })
        .expect(422)
      await post()
        .send({
          ...target,
          connected: { ...connected, phrase: 'quoted observations here' },
        })
        .expect(422)
      await post()
        .send({
          ...target,
          connected: { ...connected, phrase: 'bibliography entry marker' },
        })
        .expect(422)
      await post()
        .send({ ...(await selection(`${phrase}.`)), connected })
        .expect(422)
      await post(path, visitor.cookie)
        .send({ ...target, connected })
        .expect(404)
      assert.equal(searches.length, 0)
    },
  )

  await t.test(
    'only licensed body text affects evidence and the score',
    async () => {
      const id = await create()
      await deliver(id)
      const job = (await get(`${path}/${id}`).expect(200)).body
      assert.equal(job.state, 'partial')
      assert.equal(job.connected, true)
      assert.ok(!JSON.stringify(job).includes(phrase))
      await get(`${path}/${id}/report`, visitor.cookie).expect(404)
      const saved = await report(id)
      assert.equal(saved.sources.length, 1)
      assert.equal(saved.initialScore.exactWords, 6)
      assert.equal(saved.connected.comparedSources, 1)
      assert.deepEqual(downloads, ['PMC123456', 'PMC123457'])
      assert.equal(findOutcome(saved, 'PMC123456'), 'retrieved')
      assert.equal(findOutcome(saved, 'PMC123457'), 'deduplicated')
      assert.equal(findOutcome(saved, 'PMC123458'), 'deduplicated')
      assert.equal(findOutcome(saved, 'PMC123459'), 'metadata-only')
      assert.ok(!JSON.stringify(saved.connected).includes(phrase))
      assert.deepEqual(
        saved.connected.providers.map(({ provider, status, httpStatus }) => [
          provider,
          status,
          httpStatus,
        ]),
        [
          ['europe-pmc', 'complete', 200],
          ['searxng', 'limited', 429],
        ],
      )
      assert.equal(saved.connected.providers[1].retryAfterMs, 4000)
      const [source] = saved.sources
      assert.equal(
        source.provenance.license,
        'https://creativecommons.org/licenses/by/3.0/',
      )
      assert.equal(source.external.provider.identifier, 'PMC123456')
      assert.deepEqual(source.external.authors, ['River A', 'Vale B'])
      const comparison = (
        await get(
          `${path}/${id}/report/sources/${source.sourceId}/matches/0`,
        ).expect(200)
      ).body
      assert.equal(comparison.source.text.slice(0, passage.length), passage)
      assert.deepEqual(comparison.alignment[0].source, [0, passage.length])
      const overview = (await get(`${path}/${id}/report/overview`).expect(200))
        .body
      assert.deepEqual(overview.connected, saved.connected)
    },
  )

  await t.test(
    'cache reuse checks freshness, identity, digest, and current rights',
    async () => {
      records = [candidate]
      const settings = { ...connected, providers: ['europe-pmc'] }
      async function next() {
        now += 5000
        const id = await create(settings)
        await deliver(id)
        return report(id)
      }
      assert.equal(findOutcome(await next(), 'PMC123456'), 'reused')
      assert.equal(downloads.length, 2)
      records = [
        {
          ...candidate,
          license: 'https://creativecommons.org/licenses/by/4.0/',
        },
      ]
      const mismatch = await next()
      assert.equal(findOutcome(mismatch, 'PMC123456'), 'invalid')
      assert.equal(mismatch.initialScore.status, 'no-coverage')
      assert.equal(mismatch.initialScore.percentage, null)
      assert.equal(downloads.length, 3)
      records = [candidate]
      await db.externalSourceCache.updateMany({
        data: { text: 'Different cached text' },
      })
      assert.equal(findOutcome(await next(), 'PMC123456'), 'retrieved')
      assert.equal(downloads.length, 4)
      now += 86_400_001
      assert.equal(findOutcome(await next(), 'PMC123456'), 'retrieved')
      assert.equal(downloads.length, 5)
      assert.equal(await db.externalSourceCache.count(), 1)
    },
  )

  await t.test(
    'cancellation before retrieval revokes access to further outbound stages',
    async () => {
      now += 5000
      const id = await create()
      const start = searches.length
      cancelAtSearch = async () => {
        cancelAtSearch = undefined
        await post(`${path}/${id}/cancel`).expect(200)
      }
      await deliver(id)
      assert.equal(searches.length, start + 1)
      assert.equal(downloads.length, 5)
      assert.equal(
        (await get(`${path}/${id}`).expect(200)).body.state,
        'canceled',
      )
      await get(`${path}/${id}/report`).expect(409)
    },
  )
}
