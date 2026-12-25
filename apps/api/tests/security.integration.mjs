import assert from 'node:assert/strict'
import { Buffer } from 'node:buffer'
import { randomBytes, randomUUID } from 'node:crypto'
import { mkdtemp, realpath, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import request from 'supertest'
import { createApp } from '../dist/app.js'
import { loadConfig } from '../dist/config.js'
import { connectDatabase } from '../dist/database.js'
import { DocumentStore } from '../dist/documents.js'
import { sha256 } from '../dist/hash.js'
import { createLogger } from '../dist/logger.js'
import { apiRoutes } from '../dist/routes.js'
import { scoreFilters } from '../dist/similarity-score.js'
import { LocalBlobStorage } from '../dist/storage.js'
import { fill, operations } from './security-operations.mjs'

const text = 'Field team recorded seven levels of water.'
const extraction = {
  profile: 'textora-extraction-v1',
  status: 'ready',
  text,
  normalizedText: text,
  mapping: [],
  paragraphs: [[0, text.length]],
  sentences: [],
  pages: [],
  headings: [],
  quotations: [],
  citations: [],
  bibliography: null,
  statistics: { words: 7, characters: text.length },
}
const queries = {
  '/v1/documents/{documentId}/versions/compare': (ids) => ({
    before: ids.versionId,
    after: ids.secondVersionId,
  }),
  '/v1/sources/{sourceId}/passages': () => ({ q: 'water' }),
}

export async function verifySecurity(t, databaseUrl) {
  const database = connectDatabase(databaseUrl)
  const root = await mkdtemp(join(await realpath(tmpdir()), 'textora-access-'))
  t.after(async () => {
    await database.$disconnect()
    await rm(root, { recursive: true, force: true })
  })
  const config = loadConfig({ TEXTORA_ANALYSIS_TOKEN: 'a'.repeat(32) })
  const storage = new LocalBlobStorage(root)
  const documents = new DocumentStore(database, storage)
  const routes = await apiRoutes(config, database, storage)
  const api = request(createApp(createLogger('silent'), routes))

  // Creates one record of every private kind for an account.
  async function account(name) {
    const token = randomBytes(32).toString('base64url')
    const { id: ownerId } = await database.user.create({
      data: {
        email: `${name}-access@example.test`,
        passwordHash: 'fixture',
        sessions: {
          create: {
            tokenHash: sha256(token),
            expiresAt: new Date(Date.now() + 3_600_000),
          },
        },
      },
    })
    const bytes = Buffer.from(text)
    const title = `${name} private title`
    const document = await documents.create(
      ownerId,
      { title, mediaType: 'text/plain' },
      bytes,
      extraction,
    )
    const second = await documents.addVersion(
      ownerId,
      document.id,
      'text/plain',
      bytes,
      extraction,
    )
    const source = await database.sourceDocument.create({
      data: {
        ownerId,
        text,
        textSha256: sha256(text),
        extractionProfile: 'fixture',
        segmentationProfile: 'fixture',
        indexProfile: 'unicode-words-v1',
        passages: {
          create: {
            ordinal: 0,
            startUtf16: 0,
            endUtf16: text.length,
            terms: ['water'],
          },
        },
      },
    })
    const label = await database.libraryLabel.create({
      data: { ownerId, kind: 'folder', name: title },
    })
    const wordRanges = [...text.matchAll(/\p{L}+/gu)].map(
      ({ index, 0: word }) => [index, index + word.length],
    )
    const range = [0, text.length - 1]
    const evidence = { text: text.slice(0, -1), truncated: false }
    const settings = scoreFilters.parse({})
    const job = await database.analysisJob.create({
      data: {
        ownerId,
        versionId: document.version.id,
        sourceIds: [source.id],
        settings,
        state: 'COMPLETE',
        report: {
          create: {
            payload: {
              profile: 'local-similarity-report-v1',
              documentId: document.id,
              versionId: document.version.id,
              submittedTitle: title,
              submittedFileSha256: sha256(bytes),
              extractionProfile: extraction.profile,
              algorithms: {
                exact: 'exact-alignment-v2',
                nearExact: 'near-exact-alignment-v1',
              },
              settings,
              scoreText: { wordRanges, quotations: [], bibliography: null },
              initialScore: { status: 'available', percentage: 100 },
              coverage: {
                requestedSources: 1,
                comparedSources: 1,
                completeSources: 1,
              },
              sources: [
                {
                  sourceId: source.id,
                  textSha256: sha256(text),
                  provenance: { title, origin: 'PASTED_TEXT', license: null },
                  coverage: { exact: 'complete', nearExact: 'complete' },
                  exact: {
                    submittedWordCount: wordRanges.length,
                    sourceWordCount: wordRanges.length,
                    matches: [
                      {
                        wordCount: wordRanges.length,
                        submittedWordStart: 0,
                        sourceWordStart: 0,
                        submitted: range,
                        source: range,
                        submittedEvidence: evidence,
                        sourceEvidence: evidence,
                      },
                    ],
                  },
                  nearExact: null,
                },
              ],
            },
            shares: {
              create: {
                tokenHash: sha256(randomBytes(32)),
                summary: {},
                expiresAt: new Date(Date.now() + 3_600_000),
              },
            },
          },
        },
      },
      include: { report: { include: { shares: true } } },
    })
    const batchId = randomUUID()
    await database.analysisBatch.create({
      data: {
        id: batchId,
        ownerId,
        fingerprint: sha256(name),
        outcomes: [{ jobId: job.id }],
      },
    })
    return {
      ownerId,
      title,
      send: ({ method, path, body }, ids) =>
        api[method](fill(path, ids))
          .query(queries[path]?.(ids) ?? {})
          .set({ Origin: config.origin, Cookie: `textora_session=${token}` })
          .send(body),
      ids: {
        documentId: document.id,
        versionId: document.version.id,
        secondVersionId: second.id,
        sourceId: source.id,
        labelId: label.id,
        jobId: job.id,
        batchId,
        shareId: job.report.shares[0].id,
      },
    }
  }

  const [owner, intruder] = [await account('owner'), await account('intruder')]
  const snapshot = async () => {
    const where = { ownerId: owner.ownerId }
    const orderBy = { id: 'asc' }
    return JSON.stringify(
      await Promise.all([
        database.document.findMany({
          where,
          orderBy,
          include: {
            versions: { orderBy },
            versionUploads: true,
            labels: true,
          },
        }),
        database.sourceDocument.findMany({ where, orderBy }),
        database.libraryLabel.findMany({ where, orderBy }),
        database.analysisBatch.findMany({ where, orderBy }),
        database.analysisJob.findMany({
          where,
          orderBy,
          include: {
            report: { include: { shares: true, referenceVerifications: true } },
          },
        }),
      ]),
    )
  }
  const targeted = operations.filter(({ path }) => path.includes('{'))
  // The response omits everything that would reveal whether the record exists.
  const visible = ({ status, body }) => ({
    status,
    code: body.error?.code,
    message: body.error?.message,
  })

  await t.test(
    'the owner can read every record used in the sweep',
    async () => {
      const readable = targeted.filter(({ method }) => method === 'get')
      assert.ok(readable.length > 20)
      for (const operation of readable) {
        const { status } = await owner.send(operation, owner.ids)
        // The fixture has no saved citations to verify.
        const expected = operation.path.endsWith('/verification') ? 409 : 200
        assert.equal(status, expected, operation.path)
      }
    },
  )

  await t.test(
    'another account cannot reach, change or detect any record',
    async () => {
      const before = await snapshot()
      const missing = Object.fromEntries(
        Object.keys(owner.ids).map((name) => [name, randomUUID()]),
      )
      for (const operation of targeted) {
        const name = `${operation.method} ${operation.path}`
        const body =
          operation.body && 'sourceId' in operation.body
            ? { sourceId: owner.ids.sourceId }
            : operation.body
        const response = await intruder.send({ ...operation, body }, owner.ids)
        // Embedding is off here and refuses before it looks up any source.
        const expected = operation.path.endsWith('/embeddings') ? 503 : 404
        assert.equal(response.status, expected, name)
        assert.doesNotMatch(response.text, /owner private/u, name)
        assert.deepEqual(
          visible(response),
          visible(await intruder.send(operation, missing)),
          name,
        )
      }
      assert.equal(await snapshot(), before)
    },
  )

  await t.test(
    'a record nested under the wrong parent is not served',
    async () => {
      const ids = { ...owner.ids, documentId: intruder.ids.documentId }
      const jobs = { ...owner.ids, jobId: intruder.ids.jobId }
      for (const { path, ...operation } of targeted.filter(({ path }) =>
        /\{(?:versionId|shareId)\}/u.test(path),
      )) {
        const mixed = path.includes('{shareId}') ? jobs : ids
        const { status } = await intruder.send({ path, ...operation }, mixed)
        assert.equal(status, 404, path)
      }
    },
  )

  await t.test(
    'private records cannot be selected through a request body',
    async () => {
      const own = intruder.ids
      const analysis = { method: 'post', path: '/v1/analysis-jobs' }
      const selection = { documentId: own.documentId, versionId: own.versionId }
      for (const body of [
        {
          documentId: owner.ids.documentId,
          versionId: owner.ids.versionId,
          sourceIds: [own.sourceId],
        },
        {
          ...selection,
          versionId: owner.ids.versionId,
          sourceIds: [own.sourceId],
        },
        { ...selection, sourceIds: [owner.ids.sourceId] },
        { ...selection, referenceVersionIds: [owner.ids.versionId] },
      ])
        await intruder.send({ ...analysis, body }, own).expect(404)
      await intruder
        .send(
          {
            method: 'put',
            path: '/v1/documents/{documentId}/organization',
            body: { folderId: owner.ids.labelId, tagIds: [] },
          },
          own,
        )
        .expect(404)
      const { body } = await intruder
        .send(
          {
            method: 'post',
            path: '/v1/analysis-jobs/batches',
            body: {
              batchId: randomUUID(),
              documents: [
                {
                  documentId: owner.ids.documentId,
                  versionId: owner.ids.versionId,
                },
              ],
              sourceIds: [own.sourceId],
            },
          },
          own,
        )
        .expect(202)
      const batch = await intruder
        .send(
          { method: 'get', path: '/v1/analysis-jobs/batches/{batchId}' },
          { batchId: body.batchId },
        )
        .expect(200)
      assert.deepEqual(batch.body.items, [
        { index: 0, status: 'rejected', reason: 404 },
      ])
      assert.equal(
        await database.analysisJob.count({
          where: { ownerId: intruder.ownerId },
        }),
        1,
      )
    },
  )

  await t.test(
    'lists and archives contain only the caller’s records',
    async () => {
      const lists = operations.filter(
        ({ method, path }) =>
          method === 'get' &&
          !path.includes('{') &&
          path !== '/v1/admin/health',
      )
      assert.ok(lists.length > 8)
      for (const operation of lists) {
        const response = await intruder.send(operation, {})
        if (operation.path.endsWith('/compare')) continue
        assert.equal(response.status, 200, operation.path)
        for (const id of [
          owner.ownerId,
          owner.title,
          ...Object.values(owner.ids),
        ])
          assert.ok(!response.text.includes(id), operation.path)
      }
      await intruder
        .send({ method: 'get', path: '/v1/admin/health' }, {})
        .expect(403)
    },
  )
}
