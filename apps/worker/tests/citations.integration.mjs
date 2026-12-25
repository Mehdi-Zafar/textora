import assert from 'node:assert/strict'
import { Buffer } from 'node:buffer'
import { once } from 'node:events'
import { createServer } from 'node:http'
import { Router } from 'express'
import request from 'supertest'
import {
  fixtureComparison,
  fixtureExtraction,
} from '../../../tests/fixtures/analysis-worker.mjs'
import { analysisRoutes } from '../../api/dist/analysis-routes.js'
import { createApp } from '../../api/dist/app.js'
import { authRoutes } from '../../api/dist/auth.js'
import { createCrossrefProvider } from '../../api/dist/crossref.js'
import { connectDatabase } from '../../api/dist/database.js'
import { createDiscoveryService } from '../../api/dist/discovery.js'
import { extractionClient } from '../../api/dist/extraction.js'
import { sha256 } from '../../api/dist/hash.js'
import { processDelivery } from '../../api/dist/local-analysis.js'
import { createLogger } from '../../api/dist/logger.js'
import { lexicalProfile } from '../../api/dist/source-index.js'
import { signedIn } from './jobs.integration.mjs'

const origin = 'http://127.0.0.1:5173'
const path = '/v1/analysis-jobs'
const sourceText = 'Coastal teams document changes in the sheltered wetlands.'
const ids = Array.from({ length: 26 }, (_, index) => index + 1)
const wrappedCitation = '[1,\r\n p. 5]'
const verificationEntries = new Map([
  [
    2,
    '[2] M. Reed, “A coastal survey,” Ocean Letters, 2026. https://doi.org/10.1234/survey',
  ],
  [
    3,
    '[3] M. Reed, “A different survey,” Ocean Letters, 2026. DOI: 10.1234/missing.',
  ],
  [
    4,
    '[4] M. Reed, “A fourth survey,” Ocean Letters, 2026. DOI: 10.1234/limited.',
  ],
])
const text = [
  `📚 ${sourceText} ${wrappedCitation} ${ids
    .slice(1)
    .map((id) => `[${id}]`)
    .join(' ')} The the team could of written a diferent report.`,
  '',
  'References',
  ...ids.map(
    (id) =>
      verificationEntries.get(id) ?? `[${id}] M. Reed, Coastal survey ${id}.`,
  ),
].join('\r\n')

export async function verifyCitationReports(t, databaseUrl) {
  const db = connectDatabase(databaseUrl)
  t.after(() => db.$disconnect())
  let tick = 0
  const requests = []
  const adapter = createCrossrefProvider({
    now: () => tick,
    fetcher: async (url, options) => {
      requests.push(url.href)
      assert.equal(options.method, 'GET')
      assert.equal(options.body, undefined)
      if (url.pathname.endsWith('/missing'))
        return new globalThis.Response(null, { status: 404 })
      if (url.pathname.endsWith('/limited'))
        return new globalThis.Response(null, {
          status: 429,
          headers: { 'Retry-After': '10' },
        })
      assert.equal(url.pathname, '/v1/works/10.1234/survey')
      return globalThis.Response.json({
        status: 'ok',
        'message-type': 'work',
        message: {
          DOI: '10.1234/survey',
          title: ['A coastal survey'],
          author: [{ given: 'Mina', family: 'Reed' }],
        },
      })
    },
  })
  const discovery = createDiscoveryService(
    {
      enabled: true,
      limits: {
        requestsPerProvider: 1,
        candidatesPerRequest: 1,
        timeoutMs: 4000,
      },
    },
    [adapter],
  )
  let assessmentCalls = 0
  const router = Router()
    .use('/v1/auth', await authRoutes(db, origin))
    .use(
      path,
      analysisRoutes(db, origin, true, [], undefined, discovery, async () => {
        assessmentCalls++
        throw new Error('Assessment should be withheld')
      }),
    )
    .use('/local-only', analysisRoutes(db, origin, true))
  const api = request(createApp(createLogger('silent'), router))
  const owner = await signedIn(api, 'citation-report-owner')
  const visitor = await signedIn(api, 'citation-report-visitor')
  const get = (url, session = owner) =>
    api.get(url).set('Cookie', session.cookie)
  const source = await db.sourceDocument.create({
    data: {
      ownerId: owner.id,
      text: sourceText,
      textSha256: sha256(sourceText),
      extractionProfile: 'textora-extraction-v1',
      segmentationProfile: 'paragraphs-v1',
      indexProfile: lexicalProfile,
    },
  })
  const fixture = await fixtureExtraction('text/plain', Buffer.from(text))
  const analyzer = createServer((input, output) => {
    input.resume()
    output.writeHead(200, { 'Content-Type': 'application/json' })
    output.end(JSON.stringify(fixture))
  }).listen(0, '127.0.0.1')
  await once(analyzer, 'listening')
  t.after(() => new Promise((resolve) => analyzer.close(resolve)))
  const extract = extractionClient(
    `http://127.0.0.1:${analyzer.address().port}`,
    'fixture-token',
  )
  const { citationExtraction, writingAnalysis, ...legacyFields } =
    await extract('text/plain', Buffer.from(text))
  assert.equal(legacyFields.status, 'ready')
  assert.equal(citationExtraction.references.length, 26)
  async function createJob(result) {
    const doc = await db.document.create({
      data: {
        ownerId: owner.id,
        state: 'READY',
        title: 'Coastal notes',
        versions: {
          create: {
            number: 1,
            mediaType: 'text/plain',
            sizeBytes: Buffer.byteLength(text),
            sha256: sha256(text),
            extraction: {
              create: {
                profile: result.profile,
                status: result.status,
                result,
              },
            },
          },
        },
      },
      include: { versions: true },
    })
    const {
      body: { jobId },
    } = await api
      .post(path)
      .set('Cookie', owner.cookie)
      .set('Origin', origin)
      .send({
        documentId: doc.id,
        versionId: doc.versions[0].id,
        sourceIds: [source.id],
      })
      .expect(202)
    return { jobId, documentId: doc.id, versionId: doc.versions[0].id }
  }

  await t.test(
    'exposes paged original citation and reference locations to the report owner',
    async () => {
      const job = await createJob({
        ...legacyFields,
        citationExtraction,
        writingAnalysis,
      })
      const url = `${path}/${job.jobId}/report/citations`
      const writingUrl = `${path}/${job.jobId}/report/writing`
      const assessmentUrl = `${path}/${job.jobId}/report/ai-assessment`
      await get(url).expect(409)
      await get(writingUrl).expect(409)
      await get(assessmentUrl).expect(409)
      await processDelivery(db, fixtureComparison, {
        id: job.jobId,
        generation: 0,
      })
      await api.get(url).expect(401)
      await get(url, visitor).expect(404)
      await api.get(writingUrl).expect(401)
      await get(writingUrl, visitor).expect(404)
      await api.get(assessmentUrl).expect(401)
      await get(assessmentUrl, visitor).expect(404)
      const assessment = (await get(assessmentUrl).expect(200)).body
      assert.equal(assessment.status, 'unavailable')
      assert.equal(assessment.reason, 'independent-evaluation-pending')
      assert.equal(assessment.versionId, job.versionId)
      assert.deepEqual(assessment.passages, [])
      assert.equal(assessmentCalls, 0)
      const writing = (await get(writingUrl).expect(200)).body
      assert.equal(writing.versionId, job.versionId)
      assert.equal(writing.status, 'available')
      assert.equal(writing.metricsProfile, 'writing-metrics-v1')
      assert.equal(writing.feedbackProfile, 'english-feedback-v1')
      assert.deepEqual(
        writing.suggestions.map(({ range }) => text.slice(...range)),
        ['The the', 'of', 'diferent'],
      )
      await get(`${url}?citationOffset=2001`).expect(400)
      await get(`${url}?referenceOffset=-1`).expect(400)
      const { body } = await get(url).expect(200)
      assert.equal(body.status, 'available')
      assert.equal(body.profile, 'ieee-apa-citations-v2')
      assert.equal(body.versionId, job.versionId)
      assert.equal(body.documentId, job.documentId)
      assert.equal(body.citationCount, 26)
      assert.equal(body.referenceCount, 26)
      assert.equal(body.citations.length, 25)
      assert.equal(body.references.length, 25)
      assert.equal(body.truncated, false)
      assert.equal(text.slice(...body.citations[0].range), wrappedCitation)
      assert.equal(
        text.slice(...body.references[0].range),
        '[1] M. Reed, Coastal survey 1.',
      )
      assert.ok(
        text.slice(...body.bibliographySection).startsWith('References\r\n'),
      )
      const next = await get(
        `${url}?citationOffset=${body.nextCitationOffset}&referenceOffset=${body.nextReferenceOffset}`,
      ).expect(200)
      assert.equal(next.body.nextCitationOffset, null)
      assert.equal(next.body.nextReferenceOffset, null)
      assert.equal(next.body.citations.length, 1)
      assert.equal(next.body.references.length, 1)
      assert.equal(text.slice(...next.body.citations[0].range), '[26]')
      assert.equal(
        text.slice(...next.body.references[0].range),
        '[26] M. Reed, Coastal survey 26.',
      )
      const linkUrl = `${path}/${job.jobId}/report/citation-links`
      await get(linkUrl, visitor).expect(404)
      const linked = (await get(`${linkUrl}?citationOffset=25`).expect(200))
        .body
      assert.equal(linked.linkProfile, 'citation-links-v1')
      assert.equal(linked.citationCounts.linked, 26)
      assert.equal(linked.referenceCounts.linked, 26)
      assert.equal(linked.nextCitationOffset, null)
      assert.equal(linked.nextReferenceOffset, 25)
      assert.equal(linked.citations.length, 1)
      assert.equal(linked.citations[0].status, 'linked')
      const [candidate] = linked.citations[0].targets[0].candidates
      assert.equal(candidate.referenceIndex, 25)
      assert.equal(
        text.slice(...candidate.range),
        '[26] M. Reed, Coastal survey 26.',
      )
    },
  )

  await t.test(
    'older snapshots report unavailable structured markers',
    async () => {
      const { jobId } = await createJob(legacyFields)
      await processDelivery(db, fixtureComparison, { id: jobId, generation: 0 })
      const { body } = await get(`${path}/${jobId}/report/citations`).expect(
        200,
      )
      assert.equal(body.status, 'unavailable')
      assert.equal(body.profile, null)
      assert.deepEqual(body.citations, [])
      assert.deepEqual(body.references, [])
      const linked = (
        await get(`${path}/${jobId}/report/citation-links`).expect(200)
      ).body
      assert.equal(linked.status, 'unavailable')
      assert.equal(linked.linkProfile, null)
      assert.equal(linked.referenceCounts, null)
      const writing = (await get(`${path}/${jobId}/report/writing`).expect(200))
        .body
      assert.equal(writing.status, 'unavailable')
      assert.equal(writing.metrics, null)
      assert.deepEqual(writing.suggestions, [])
    },
  )

  await t.test(
    'DOI verification requires owner approval and keeps observed evidence with the report',
    async () => {
      const job = await createJob({ ...legacyFields, citationExtraction })
      const reference = (index, prefix = path) =>
        `${prefix}/${job.jobId}/report/references/${index}/verification`
      const url = reference(1)
      const consent = {
        consent: true,
        provider: 'crossref',
        doi: '10.1234/survey',
      }
      const post = (
        target = url,
        body = consent,
        session = owner,
        requestOrigin = origin,
      ) =>
        api
          .post(target)
          .set('Cookie', session.cookie)
          .set('Origin', requestOrigin)
          .send(body)
      await post().expect(409)
      await processDelivery(db, fixtureComparison, {
        id: job.jobId,
        generation: 0,
      })
      const reportBefore = (
        await get(`${path}/${job.jobId}/report`).expect(200)
      ).body
      await api.get(url).expect(401)
      await get(url, visitor).expect(404)
      await post(url, consent, visitor).expect(404)
      await post(url, consent, owner, 'https://other.example.test').expect(403)
      await post(url, { ...consent, consent: false }).expect(400)
      await post(url, { ...consent, doi: '10.1234/other' }).expect(400)
      await get(reference(1999)).expect(404)
      const unsupported = (await get(reference(0)).expect(200)).body
      assert.equal(unsupported.result.reason, 'no-doi')
      const disabled = (await get(reference(1, '/local-only')).expect(200)).body
      assert.equal(disabled.result.reason, 'disabled')
      const preview = (await get(url).expect(200)).body
      assert.equal(preview.doi, consent.doi)
      assert.equal(text.slice(...preview.range), verificationEntries.get(2))
      assert.equal(preview.result.status, 'not-checked')
      assert.deepEqual(requests, [])

      const checked = await post()
        .expect(200)
        .expect('Cache-Control', 'private, no-store')
      assert.equal(checked.body.result.status, 'verified')
      assert.equal(checked.body.result.evidence.title, 'A coastal survey')
      assert.equal(checked.body.result.evidence.identifier, consent.doi)
      assert.equal(
        checked.body.result.evidence.metadataUrl,
        'https://api.crossref.org/v1/works/10.1234/survey',
      )
      assert.deepEqual((await post().expect(200)).body, checked.body)
      const stored = (await get(reference(1, '/local-only')).expect(200)).body
      assert.equal(stored.providerEnabled, false)
      assert.deepEqual(stored.result, checked.body.result)
      assert.deepEqual(requests, [
        'https://api.crossref.org/v1/works/10.1234/survey',
      ])

      tick += 1000
      const missing = (
        await post(reference(2), { ...consent, doi: '10.1234/missing' }).expect(
          200,
        )
      ).body
      assert.equal(missing.result.status, 'unresolved')
      assert.equal(missing.result.lookup.httpStatus, 404)
      tick += 1000
      const limited = (
        await post(reference(3), { ...consent, doi: '10.1234/limited' }).expect(
          200,
        )
      ).body
      assert.equal(limited.result.status, 'unavailable')
      assert.equal(limited.result.lookup.httpStatus, 429)
      assert.equal(limited.result.lookup.retryAfterMs, 10_000)
      assert.equal(
        await db.referenceVerification.count({ where: { jobId: job.jobId } }),
        1,
      )
      assert.deepEqual(
        (await get(`${path}/${job.jobId}/report`).expect(200)).body,
        reportBefore,
      )
      await db.analysisJob.delete({ where: { id: job.jobId } })
      await get(url).expect(404)
      assert.equal(
        await db.referenceVerification.count({ where: { jobId: job.jobId } }),
        0,
      )
    },
  )
}
