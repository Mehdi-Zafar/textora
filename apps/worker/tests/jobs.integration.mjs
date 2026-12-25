import assert from 'node:assert/strict'
import { Buffer } from 'node:buffer'
import { createHash, randomBytes } from 'node:crypto'
import { setTimeout } from 'node:timers/promises'
import { Router } from 'express'
import request from 'supertest'
import { analysisRoutes } from '../../api/dist/analysis-routes.js'
import { createApp } from '../../api/dist/app.js'
import { authRoutes } from '../../api/dist/auth.js'
import { ComparisonUnavailable } from '../../api/dist/comparison-client.js'
import { connectDatabase } from '../../api/dist/database.js'
import { DocumentStore } from '../../api/dist/documents.js'
import { processDelivery } from '../../api/dist/local-analysis.js'
import { createLogger } from '../../api/dist/logger.js'
import { lexicalProfile } from '../../api/dist/source-index.js'
import { startAnalysisWorker } from '../dist/worker.js'

const origin = 'http://127.0.0.1:5173'
const path = '/v1/analysis-jobs'
const text = 'coastal teams document unusual winter tides'
const wordRanges = [...text.matchAll(/\w+/g)].map((m) => [
  m.index,
  m.index + m[0].length,
])
const hash = createHash('sha256').update(text).digest('hex')
const logger = createLogger('silent')

export async function signedIn(api, label) {
  const credentials = {
    email: `${label}@example.test`,
    password: randomBytes(24).toString('base64url'),
  }
  await api
    .post('/v1/auth/register')
    .set('Origin', origin)
    .send(credentials)
    .expect(202)
  const session = await api
    .post('/v1/auth/login')
    .set('Origin', origin)
    .send(credentials)
    .expect(200)
  return {
    id: session.body.user.id,
    cookie: session.headers['set-cookie'][0].split(';')[0],
  }
}

async function waitFor(read, predicate) {
  const deadline = Date.now() + 20_000
  for (;;) {
    const result = await read()
    if (predicate(result)) return result
    assert.ok(Date.now() < deadline, `Unexpected job state: ${result.state}`)
    await setTimeout(100)
  }
}

export async function verifyAnalysis(t, databaseUrl, redisUrl) {
  const db = connectDatabase(databaseUrl)
  const app = async (connection) =>
    request(
      createApp(
        logger,
        Router()
          .use('/v1/auth', await authRoutes(connection, origin))
          .use(path, analysisRoutes(connection, origin, true)),
      ),
    )
  const api = await app(db)
  const owner = await signedIn(api, 'analysis-owner')
  const visitor = await signedIn(api, 'analysis-visitor')
  const makeDocument = (ownerId, title) =>
    db.document.create({
      data: {
        ownerId,
        state: 'READY',
        title,
        versions: {
          create: {
            number: 1,
            mediaType: 'text/plain',
            sizeBytes: text.length,
            sha256: hash,
            extraction: {
              create: {
                profile: 'textora-extraction-v1',
                status: 'ready',
                result: {
                  text,
                  quotations: [[0, text.length]],
                  bibliography: null,
                },
              },
            },
          },
        },
      },
      include: { versions: true },
    })
  const document = await makeDocument(owner.id, 'Research notes')
  const createSource = (ownerId) =>
    db.sourceDocument.create({
      data: {
        ownerId,
        text,
        textSha256: hash,
        extractionProfile: 'fixture-v1',
        segmentationProfile: 'fixture-v1',
        indexProfile: lexicalProfile,
      },
    })
  const source = await createSource(owner.id)
  const foreign = await createSource(visitor.id)
  const selection = {
    documentId: document.id,
    versionId: document.versions[0].id,
    sourceIds: [source.id],
  }
  const post = (resource = path, cookie = owner.cookie) =>
    api.post(resource).set('Cookie', cookie).set('Origin', origin)
  const get = (resource, cookie = owner.cookie) =>
    api.get(resource).set('Cookie', cookie)
  const create = async () =>
    (await post().send(selection).expect(202)).body.jobId
  const status = async (id) => (await get(`${path}/${id}`).expect(200)).body
  const complete = (id, state = 'complete') =>
    waitFor(
      () => status(id),
      (row) => row.state === state,
    )

  let stop
  let pause
  let layoutFailures = 0
  let layoutLimit = false
  let nearUnavailable = false
  let exactCalls = 0
  const client = {
    async wordRanges() {
      if (layoutFailures > 0) {
        layoutFailures--
        throw new ComparisonUnavailable()
      }
      return layoutLimit ? 'limit' : { wordRanges }
    },
    async exact() {
      exactCalls++
      if (pause) {
        pause.entered.resolve()
        await pause.release.promise
      }
      return {
        profile: 'exact-alignment-v2',
        minimumWordsPerMatch: 5,
        submittedWordCount: 6,
        sourceWordCount: 6,
        outputTruncated: false,
        matches: [
          {
            submitted: [0, text.length],
            source: [0, text.length],
            submittedWordStart: 0,
            sourceWordStart: 0,
            wordCount: 6,
          },
        ],
      }
    },
    async nearExact() {
      if (nearUnavailable) throw new ComparisonUnavailable()
      return {
        profile: 'near-exact-alignment-v1',
        submittedWordCount: 6,
        sourceWordCount: 6,
        candidateSearchTruncated: false,
        outputTruncated: false,
        matches: [],
      }
    },
  }
  t.after(async () => {
    pause?.release.resolve()
    try {
      await stop?.()
    } finally {
      await db.$disconnect()
    }
  })
  let originalId
  await t.test(
    'persists authorized settings before dispatch and publishes one report',
    async () => {
      await api.post(path).set('Origin', origin).send(selection).expect(401)
      await api
        .post(path)
        .set('Cookie', owner.cookie)
        .send(selection)
        .expect(403)
      await post()
        .send({ ...selection, sourceIds: [foreign.id] })
        .expect(404)
      await post()
        .send({ ...selection, sourceIds: [source.id, source.id] })
        .expect(400)
      originalId = await create()
      assert.equal((await status(originalId)).state, 'queued')
      await get(`${path}/${originalId}/report/matches`).expect(409)
      await get(`${path}/${originalId}/report/sources`).expect(409)
      assert.equal(
        await db.similarityReport.count({ where: { jobId: originalId } }),
        0,
      )
      stop = startAnalysisWorker(db, client, redisUrl, logger)
      const result = await complete(originalId)
      assert.equal(result.attempt, 1)
      assert.equal(result.processedSources, 1)
      await processDelivery(db, client, { id: originalId, generation: 0 })
      assert.equal(exactCalls, 1)
      assert.equal(
        await db.similarityReport.count({ where: { jobId: originalId } }),
        1,
      )
      await get(`${path}/${originalId}`, visitor.cookie).expect(404)
      await post(`${path}/${originalId}/cancel`, visitor.cookie).expect(404)
    },
  )

  await t.test(
    'cancellation fences the in-flight delivery and retry uses a new generation',
    async () => {
      pause = {
        entered: Promise.withResolvers(),
        release: Promise.withResolvers(),
      }
      const id = await create()
      try {
        await Promise.race([
          pause.entered.promise,
          setTimeout(15_000, null, { ref: false }).then(() => {
            throw new Error('Comparison never started')
          }),
        ])
        assert.equal((await status(id)).state, 'comparing')
        const calls = exactCalls
        await processDelivery(db, client, { id, generation: 0 })
        assert.equal(exactCalls, calls)
        await post(`${path}/${id}/cancel`).expect(200)
        assert.equal((await status(id)).state, 'canceled')
        await get(`${path}/${id}/report`).expect(409)
        await post(`${path}/${id}/retry`).expect(202)
      } finally {
        pause.release.resolve()
        pause = undefined
      }
      const result = await complete(id)
      assert.equal(result.attempt, 1)
      assert.equal(
        (await db.analysisJob.findUnique({ where: { id } })).generation,
        1,
      )
      await post(`${path}/${id}/cancel`).expect(409)
      await post(`${path}/${id}/retry`).expect(409)
    },
  )

  await t.test(
    'recovers expired work and retries a transient analyzer failure',
    async () => {
      layoutFailures = 1
      const job = await db.analysisJob.create({
        data: {
          ownerId: owner.id,
          versionId: selection.versionId,
          sourceIds: [source.id],
          settings: {},
          state: 'COMPARING',
          attempt: 1,
          leaseUntil: new Date(0),
        },
      })
      const result = await complete(job.id)
      assert.equal(result.attempt, 3)
      assert.equal(
        (await db.analysisJob.findUnique({ where: { id: job.id } })).generation,
        2,
      )
    },
  )

  await t.test(
    'records input failures and partial coverage without a false zero',
    async () => {
      layoutLimit = true
      const failed = await create()
      assert.equal((await complete(failed, 'failed')).reason, 'INPUT_LIMIT')
      await get(`${path}/${failed}/report`).expect(409)
      layoutLimit = false
      nearUnavailable = true
      const partial = await create()
      await complete(partial, 'partial')
      const report = (await get(`${path}/${partial}/report`).expect(200)).body
      assert.equal(report.initialScore.percentage, 100)
      const readerPath = `${path}/${partial}/report/matches`
      await api.get(readerPath).expect(401)
      await get(readerPath, visitor.cookie).expect(404)
      const reader = await get(readerPath)
        .expect('Cache-Control', 'no-store')
        .expect(200)
      assert.deepEqual(reader.body, {
        jobId: partial,
        documentId: selection.documentId,
        versionId: selection.versionId,
        matches: [{ type: 'exact', submitted: [0, text.length] }],
      })
      const sourcesPath = `${path}/${partial}/report/sources`
      await api.get(sourcesPath).expect(401)
      await get(sourcesPath, visitor.cookie).expect(404)
      const sources = await get(sourcesPath)
        .expect('Cache-Control', 'no-store')
        .expect(200)
      assert.deepEqual(sources.body, {
        jobId: partial,
        documentId: selection.documentId,
        versionId: selection.versionId,
        sources: [
          {
            sourceId: source.id,
            provenance: null,
            coverage: { exact: 'complete', nearExact: 'unavailable' },
            excluded: false,
            matchedWords: 6,
            matches: [{ type: 'exact', submitted: [0, text.length] }],
          },
        ],
      })
      const detailPath = `${sourcesPath}/${source.id}/matches/0`
      await api.get(detailPath).expect(401)
      await get(detailPath, visitor.cookie).expect(404)
      await get(`${sourcesPath}/${foreign.id}/matches/0`).expect(404)
      await get(`${sourcesPath}/${source.id}/matches/1`).expect(404)
      const comparison = await get(detailPath)
        .expect('Cache-Control', 'no-store')
        .expect(200)
      const passage = {
        range: [0, text.length],
        text,
        truncated: false,
        citations: null,
      }
      assert.deepEqual(comparison.body, {
        jobId: partial,
        sourceId: source.id,
        matchIndex: 0,
        type: 'exact',
        submitted: passage,
        source: passage,
        alignment: [
          {
            operation: 'equal',
            wordCount: 6,
            submitted: passage.range,
            source: passage.range,
          },
        ],
      })
      assert.deepEqual(report.sources[0].coverage, {
        exact: 'complete',
        nearExact: 'unavailable',
      })
      const viewPath = `${path}/${partial}/report/view`
      await get(viewPath, visitor.cookie).expect(404)
      await api.post(viewPath).set('Cookie', owner.cookie).send({}).expect(403)
      await post(viewPath)
        .send({ excludedSourceIds: [foreign.id] })
        .expect(400)
      const initialView = (
        await get(viewPath).expect('Cache-Control', 'no-store').expect(200)
      ).body
      assert.deepEqual(initialView.score, report.initialScore)
      assert.deepEqual(initialView.sources[0].matches, [
        {
          type: 'exact',
          matchIndex: 0,
          submitted: [0, text.length],
          highlights: [[0, text.length]],
          focusStart: 0,
        },
      ])
      const excludedView = (
        await post(viewPath).send({ excludeQuotations: true }).expect(200)
      ).body
      assert.equal(excludedView.score.status, 'no-eligible-words')
      assert.deepEqual(excludedView.excludedRanges, [[0, text.length]])
      assert.deepEqual(excludedView.sources[0].matches, [])
      const restoredView = (await get(viewPath).expect(200)).body
      assert.deepEqual(restoredView, initialView)
      const pdfPath = `${path}/${partial}/report/export/pdf`
      await api.post(pdfPath).set('Origin', origin).send({}).expect(401)
      await post(pdfPath, visitor.cookie).send({}).expect(404)
      await api.post(pdfPath).set('Cookie', owner.cookie).send({}).expect(403)
      await post(pdfPath)
        .send({ filters: { excludedSourceIds: [foreign.id] } })
        .expect(400)
      const download = (data) =>
        post(pdfPath)
          .send(data)
          .buffer(true)
          .expect('Content-Type', 'application/pdf')
          .expect(
            'Content-Disposition',
            'attachment; filename="textora-similarity-report.pdf"',
          )
          .expect('X-Content-Type-Options', 'nosniff')
          .expect('Cache-Control', 'no-store')
          .expect(200)
      const firstPdf = (await download({})).body
      assert.ok(Buffer.isBuffer(firstPdf))
      assert.equal(firstPdf.subarray(0, 5).toString(), '%PDF-')
      assert.deepEqual((await download({})).body, firstPdf)
      assert.notDeepEqual(
        (await download({ filters: { excludeQuotations: true } })).body,
        firstPdf,
      )
      assert.deepEqual(
        (await get(`${path}/${partial}/report`).expect(200)).body,
        report,
      )
      const filtered = await post(`${path}/${partial}/report/score`)
        .send({ matchTypes: ['near-exact'] })
        .expect(200)
      assert.equal(filtered.body.score.status, 'no-coverage')
      assert.equal(filtered.body.score.percentage, null)
    },
  )

  await t.test(
    'authorizes owned reference versions and removes their dependent jobs when deleted',
    async () => {
      nearUnavailable = false
      const reference = await makeDocument(owner.id, 'Library reference')
      const foreignDocument = await makeDocument(
        visitor.id,
        'Another owner’s reference',
      )
      const referenceVersion = reference.versions[0].id
      const input = {
        documentId: selection.documentId,
        versionId: selection.versionId,
        referenceVersionIds: [referenceVersion],
      }
      await post()
        .send({
          ...input,
          referenceVersionIds: [foreignDocument.versions[0].id],
        })
        .expect(404)
      await post()
        .send({ ...input, referenceVersionIds: [selection.versionId] })
        .expect(400)
      await post()
        .send({
          ...input,
          referenceVersionIds: [referenceVersion, referenceVersion],
        })
        .expect(400)
      const { body } = await post().send(input).expect(202)
      assert.deepEqual(body.referenceVersionIds, [referenceVersion])
      assert.equal(body.documentTitle, document.title)
      const id = body.jobId
      await complete(id)
      const history = await get(path).expect(200)
      assert.equal(history.body.jobs[0].jobId, id)
      assert.deepEqual(
        (await get(path, visitor.cookie).expect(200)).body.jobs,
        [],
      )
      await get(`${path}?cursor=${id}`, visitor.cookie).expect(404)
      const overview = await get(`${path}/${id}/report/overview`).expect(200)
      assert.equal(overview.body.coverage.matchedSources, 1)
      assert.equal(overview.body.coverage.requestedSources, 1)
      assert.equal(overview.body.score.percentage, 100)
      assert.equal(overview.body.sources, undefined)
      const reportPath = `${path}/${id}/report`
      const saved = await get(reportPath).expect(200)
      assert.equal(saved.body.sources[0].provenance.origin, 'DOCUMENT_VERSION')
      assert.deepEqual(saved.body.sources[0].reference, {
        documentId: reference.id,
        versionId: referenceVersion,
        versionNumber: 1,
      })
      await get(`${reportPath}/overview`, visitor.cookie).expect(404)
      const diff = await post(`${reportPath}/score`)
        .send({ excludedSourceIds: [referenceVersion] })
        .expect(200)
      assert.equal(diff.body.score.status, 'no-coverage')
      const removed = []
      const store = new DocumentStore(db, {
        remove: async (version) => removed.push(version),
      })
      assert.equal(await store.delete(owner.id, reference.id), true)
      assert.deepEqual(removed, [referenceVersion])
      assert.equal(await db.analysisJob.count({ where: { id } }), 0)
      assert.equal(await db.similarityReport.count({ where: { jobId: id } }), 0)
      await get(reportPath).expect(404)
      await get(`${path}/${originalId}/report`).expect(200)
    },
  )

  await t.test(
    'report retrieval and filters survive restart and document deletion cascades',
    async () => {
      await stop()
      stop = undefined
      const restarted = connectDatabase(databaseUrl)
      try {
        const fresh = await app(restarted)
        const report = `${path}/${originalId}/report`
        const before = (
          await fresh.get(report).set('Cookie', owner.cookie).expect(200)
        ).body
        assert.equal(before.initialScore.percentage, 100)
        assert.equal(
          before.sources[0].exact.matches[0].sourceEvidence.text,
          text,
        )
        const filtered = await fresh
          .post(`${report}/score`)
          .set('Cookie', owner.cookie)
          .set('Origin', origin)
          .send({ excludeQuotations: true })
          .expect(200)
        assert.equal(filtered.body.score.status, 'no-eligible-words')
        assert.deepEqual(
          (await fresh.get(report).set('Cookie', owner.cookie).expect(200))
            .body,
          before,
        )
        await fresh.get(report).set('Cookie', visitor.cookie).expect(404)
        await restarted.document.delete({ where: { id: document.id } })
        assert.equal(
          await restarted.similarityReport.count({
            where: { jobId: originalId },
          }),
          0,
        )
        await fresh.get(report).set('Cookie', owner.cookie).expect(404)
      } finally {
        await restarted.$disconnect()
      }
    },
  )
}
