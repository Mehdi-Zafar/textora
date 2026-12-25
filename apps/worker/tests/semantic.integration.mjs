import assert from 'node:assert/strict'
import { Buffer } from 'node:buffer'
import { Router } from 'express'
import request from 'supertest'
import {
  fixtureComparison,
  fixtureExtraction,
} from '../../../tests/fixtures/analysis-worker.mjs'
import { analysisRoutes } from '../../api/dist/analysis-routes.js'
import { createApp } from '../../api/dist/app.js'
import { authRoutes } from '../../api/dist/auth.js'
import { connectDatabase } from '../../api/dist/database.js'
import { embeddingProfile } from '../../api/dist/embedding-client.js'
import { sha256 } from '../../api/dist/hash.js'
import { processDelivery } from '../../api/dist/local-analysis.js'
import { createLogger } from '../../api/dist/logger.js'
import { SemanticIndex } from '../../api/dist/semantic-index.js'
import {
  rankSemanticWindows,
  semanticReview,
} from '../../api/dist/semantic-review.js'
import { lexicalProfile } from '../../api/dist/source-index.js'
import { sourceRoutes } from '../../api/dist/source-routes.js'
import { signedIn } from './jobs.integration.mjs'

const origin = 'http://127.0.0.1:5173'
const jobs = '/v1/analysis-jobs'
const unit = (x, y) => [x, y, ...Array(382).fill(0)]
const query = [{ ordinal: 0, vector: unit(1, 0) }]
const indexPath = (id) => `/v1/sources/${id}/embeddings`

export async function verifySemantic(t, databaseUrl) {
  const db = connectDatabase(databaseUrl)
  t.after(() => db.$disconnect())
  let embeddingRequests = 0
  let malformed = false
  let deleteOnEmbedding
  const embed = async (passages) => {
    embeddingRequests++
    if (deleteOnEmbedding) {
      await db.sourceDocument.delete({ where: { id: deleteOnEmbedding } })
      deleteOnEmbedding = undefined
    }
    return passages.map((text) => ({
      vector: malformed
        ? [1]
        : text.includes('hard negative')
          ? unit(0.6, 0.8)
          : text.includes('unrelated')
            ? unit(0, 1)
            : unit(1, 0),
      endUtf16: text.length,
      truncated: false,
    }))
  }
  const router = Router()
    .use('/v1/auth', await authRoutes(db, origin))
    .use(
      '/v1/sources',
      sourceRoutes(db, origin, () => [], new SemanticIndex(db, embed)),
    )
    .use(jobs, analysisRoutes(db, origin, true, [], semanticReview(db, embed)))
  const api = request(createApp(createLogger('silent'), router))
  const owner = await signedIn(api, 'semantic-owner')
  const visitor = await signedIn(api, 'semantic-visitor')
  const get = (path, user = owner) => api.get(path).set('Cookie', user.cookie)
  const post = (path, user = owner) =>
    api.post(path).set('Cookie', user.cookie).set('Origin', origin)
  async function makeSource(user, text) {
    return db.sourceDocument.create({
      data: {
        ownerId: user.id,
        text,
        textSha256: sha256(text),
        extractionProfile: 'textora-extraction-v1',
        segmentationProfile: 'paragraphs-v1',
        indexProfile: lexicalProfile,
        passages: {
          create: { ordinal: 0, startUtf16: 0, endUtf16: text.length },
        },
        provenance: {
          create: {
            title: 'Private field observations',
            origin: 'PASTED_TEXT',
            mediaType: 'text/plain',
            license: 'CC BY 4.0',
            fingerprint: sha256(text),
          },
        },
      },
    })
  }
  const related = await makeSource(
    owner,
    '📚 Coastal observers catalogued shelters near the bank.',
  )
  const hard = await makeSource(
    owner,
    'A hard negative sentence with similar vocabulary.',
  )
  const unrelated = await makeSource(
    owner,
    'This is an unrelated example about livestock.',
  )
  const foreign = await makeSource(visitor, related.text)
  const unselected = await makeSource(
    owner,
    '📚 Nearby field stations log vegetation.',
  )
  const selected = [related.id, hard.id, unrelated.id, foreign.id]

  await t.test(
    'persists normalized pgvector rows with UTF-16 coverage and owner scope',
    async () => {
      await api.post(indexPath(related.id)).expect(401)
      await api
        .post(indexPath(related.id))
        .set('Cookie', owner.cookie)
        .expect(403)
      await post(indexPath(foreign.id)).expect(404)
      assert.equal(embeddingRequests, 0)
      for (const source of [related, hard, unrelated, unselected])
        assert.deepEqual((await post(indexPath(source.id)).expect(200)).body, {
          profile: embeddingProfile,
          indexedWindows: 1,
          truncated: false,
        })
      await post(indexPath(foreign.id), visitor).expect(200)
      const [stored] = await db.$queryRaw`
      SELECT vector_dims(embedding) AS dimension, "startUtf16", "endUtf16"
      FROM "PassageEmbedding" WHERE "sourceId" = ${related.id}::uuid
    `
      assert.deepEqual(stored, {
        dimension: 384,
        startUtf16: 0,
        endUtf16: related.text.length,
      })
      malformed = true
      await post(indexPath(related.id)).expect(503)
      malformed = false
      assert.equal(
        await db.passageEmbedding.count({ where: { sourceId: related.id } }),
        1,
      )
      await post(indexPath(related.id)).expect(200)
      assert.equal(
        await db.passageEmbedding.count({ where: { sourceId: related.id } }),
        1,
      )
      const removed = await makeSource(
        owner,
        'This source will be deleted during inference.',
      )
      deleteOnEmbedding = removed.id
      await post(indexPath(removed.id)).expect(404)
      assert.equal(
        await db.sourceEmbeddingSet.count({ where: { sourceId: removed.id } }),
        0,
      )
      assert.equal(
        (await get(`/v1/sources/${related.id}`).expect(200)).body.source
          .textSha256,
        related.textSha256,
      )
    },
  )

  await t.test(
    'cosine ranks the authorized selection with bounded thresholds and deterministic ties',
    async () => {
      const baseline = await rankSemanticWindows(db, owner.id, selected, query)
      assert.deepEqual(
        baseline.map(({ sourceId }) => sourceId),
        [related.id],
      )
      const loose = await rankSemanticWindows(db, owner.id, selected, query, {
        minimumCosine: 0.5,
        topK: 2,
      })
      assert.deepEqual(
        loose.map(({ sourceId }) => sourceId),
        [related.id, hard.id],
      )
      const ties = await rankSemanticWindows(
        db,
        owner.id,
        [...selected, unselected.id],
        query,
        {
          minimumCosine: 0.8,
          topK: 1,
        },
      )
      assert.deepEqual(
        ties.map(({ sourceId }) => sourceId),
        [[related.id, unselected.id].sort()[0]],
      )
      assert.deepEqual(
        await rankSemanticWindows(
          db,
          visitor.id,
          [foreign.id, related.id],
          query,
        ).then((rows) => rows.map(({ sourceId }) => sourceId)),
        [foreign.id],
      )
      await assert.rejects(
        rankSemanticWindows(db, owner.id, selected, query, {
          minimumCosine: 0.5,
          topK: 21,
        }),
        RangeError,
      )
    },
  )

  await t.test(
    'reviews original excerpts and coverage independently from the verified report',
    async () => {
      const input =
        '📚 Field researchers recorded changes to the wetland during winter.'
      const extraction = await fixtureExtraction(
        'text/plain',
        Buffer.from(input),
      )
      const document = await db.document.create({
        data: {
          ownerId: owner.id,
          state: 'READY',
          title: 'Private submission',
          versions: {
            create: {
              number: 1,
              mediaType: 'text/plain',
              sizeBytes: Buffer.byteLength(input),
              sha256: sha256(input),
              extraction: {
                create: {
                  profile: extraction.profile,
                  status: extraction.status,
                  result: extraction,
                },
              },
            },
          },
        },
        include: { versions: true },
      })
      const {
        body: { jobId },
      } = await post(jobs)
        .send({
          documentId: document.id,
          versionId: document.versions[0].id,
          sourceIds: [related.id, hard.id, unrelated.id],
        })
        .expect(202)
      const path = `${jobs}/${jobId}/report`
      await post(`${path}/semantic-candidates`).expect(409)
      await processDelivery(db, fixtureComparison, { id: jobId, generation: 0 })
      const before = (await get(`${path}/overview`).expect(200)).body
      const beforeView = (await get(`${path}/view`).expect(200)).body
      assert.equal(before.semanticAvailable, true)
      await post(`${path}/semantic-candidates`, visitor).expect(404)
      const { body } = await post(`${path}/semantic-candidates`).expect(200)
      assert.equal(body.jobId, jobId)
      assert.equal(body.minimumCosine, 0.8)
      assert.equal(body.coverage.comparedSources, 3)
      assert.equal(body.coverage.queryWindows, 1)
      const [candidate] = body.candidates
      assert.equal(body.candidates.length, 1)
      assert.equal(candidate.sourceId, related.id)
      assert.deepEqual(candidate.source.range, [0, related.text.length])
      assert.equal(candidate.source.text, related.text)
      assert.equal(candidate.submitted.text, input)
      assert.equal(candidate.provenance.license, 'CC BY 4.0')
      assert.deepEqual((await get(`${path}/overview`).expect(200)).body, before)
      assert.deepEqual((await get(`${path}/view`).expect(200)).body, beforeView)

      const disabledApi = request(
        createApp(
          createLogger('silent'),
          Router().use(jobs, analysisRoutes(db, origin, true)),
        ),
      )
      assert.equal(
        (
          await disabledApi
            .get(`${path}/overview`)
            .set('Cookie', owner.cookie)
            .expect(200)
        ).body.semanticAvailable,
        undefined,
      )
      await disabledApi
        .post(`${path}/semantic-candidates`)
        .set('Cookie', owner.cookie)
        .set('Origin', origin)
        .expect(503)
    },
  )

  await t.test(
    'source deletion cascades to vector sets and passages',
    async () => {
      await db.sourceDocument.delete({ where: { id: related.id } })
      assert.equal(
        await db.sourceEmbeddingSet.count({ where: { sourceId: related.id } }),
        0,
      )
      assert.equal(
        await db.passageEmbedding.count({ where: { sourceId: related.id } }),
        0,
      )
    },
  )
}
