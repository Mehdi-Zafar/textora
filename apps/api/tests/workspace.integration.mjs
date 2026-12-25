import assert from 'node:assert/strict'
import { Buffer } from 'node:buffer'
import { randomBytes, randomUUID } from 'node:crypto'
import { Router } from 'express'
import request from 'supertest'
import { analysisRoutes } from '../dist/analysis-routes.js'
import { createApp } from '../dist/app.js'
import { sessionCookieName } from '../dist/auth.js'
import { connectDatabase } from '../dist/database.js'
import { documentRoutes } from '../dist/document-routes.js'
import { createUploadHandlers } from '../dist/document-upload.js'
import { sha256 } from '../dist/hash.js'
import { createLogger } from '../dist/logger.js'
import { lexicalProfile } from '../dist/source-index.js'

const origin = 'http://127.0.0.1:5173'
const library = '/v1/documents'
const directory = `${library}/organization`
const jobs = '/v1/analysis-jobs'
const batches = `${jobs}/batches`
const version = (document) => ({
  documentId: document.id,
  versionId: document.version.id,
})

async function account(database, label) {
  const token = randomBytes(32).toString('base64url')
  const user = await database.user.create({
    data: {
      email: `workspace-${label}@example.test`,
      passwordHash: 'session-only fixture',
      sessions: {
        create: {
          tokenHash: sha256(token),
          expiresAt: new Date(Date.now() + 3_600_000),
        },
      },
    },
  })
  return { id: user.id, cookie: `${sessionCookieName(origin)}=${token}` }
}

export async function verifyWorkspace(t, databaseUrl) {
  const database = connectDatabase(databaseUrl)
  t.after(() => database.$disconnect())
  const bytes = new Map()
  const store = {
    async put(id, data) {
      bytes.set(id, data)
    },
    async read(id) {
      return bytes.get(id)
    },
    async remove(id) {
      bytes.delete(id)
    },
  }
  const extract = async (_media, data) => ({
    profile: 'textora-extraction-v1',
    status: data.toString() === 'invalid fixture' ? 'invalid' : 'ready',
    text: data.toString(),
    quotations: [],
    bibliography: null,
  })
  const api = request(
    createApp(
      createLogger('silent'),
      Router()
        .use(
          library,
          documentRoutes(
            database,
            store,
            origin,
            createUploadHandlers(extract),
          ),
        )
        .use(jobs, analysisRoutes(database, origin, true)),
    ),
  )
  const [owner, visitor] = await Promise.all(
    ['owner', 'visitor'].map((label) => account(database, label)),
  )
  const routed = (method, path, user = owner) =>
    api[method](path).set('Cookie', user.cookie).set('Origin', origin)
  async function add(title, user = owner) {
    return (
      await routed('post', library, user)
        .send({ title, text: `Private text for ${title}` })
        .expect(201)
    ).body.document
  }
  async function label(name, kind, user = owner) {
    return (
      await routed('post', directory, user).send({ name, kind }).expect(201)
    ).body.label
  }
  const first = await add('Zebra | draft')
  const second = await add('Alpine')
  const other = await add('Private visitor submission', visitor)

  await t.test(
    'organizes owned documents with scoped CRUD, combined filters and stable sort cursors',
    async () => {
      await api.get(directory).expect(401)
      const folder = await label('Coursework', 'folder')
      const tag = await label('Reviewed', 'tag')
      const foreign = await label('Visitor folder', 'folder', visitor)
      await routed('post', directory)
        .send({ name: 'reviewed', kind: 'tag' })
        .expect(409)
      await routed('patch', `${directory}/${folder.id}`, visitor)
        .send({ name: 'Foreign rename' })
        .expect(404)
      await routed('delete', `${directory}/${folder.id}`, visitor).expect(404)
      await routed('put', `${library}/${first.id}/organization`, visitor)
        .send({ folderId: foreign.id, tagIds: [] })
        .expect(404)
      assert.deepEqual(
        (await routed('get', directory, visitor).expect(200)).body.labels,
        [foreign],
      )
      const assign = (document, input) =>
        routed('put', `${library}/${document.id}/organization`).send(input)
      await assign(first, { folderId: folder.id, tagIds: [tag.id] }).expect(204)
      await assign(first, { folderId: foreign.id, tagIds: [] }).expect(404)
      await assign(first, { folderId: tag.id, tagIds: [] }).expect(404)
      await assign(second, { folderId: folder.id, tagIds: [] }).expect(204)
      await routed('patch', `${directory}/${tag.id}`)
        .send({ name: 'Final' })
        .expect(200)
      const filtered = await routed('get', library)
        .query({ folder: folder.id, tag: tag.id, sort: 'title' })
        .expect(200)
      assert.deepEqual(
        filtered.body.documents.map(({ id }) => id),
        [first.id],
      )
      assert.deepEqual(
        filtered.body.documents[0].labels.map(({ label }) => label.name),
        ['Coursework', 'Final'],
      )
      assert.deepEqual(
        (await routed('get', library).query({ folder: foreign.id }).expect(200))
          .body.documents,
        [],
      )
      await database.$transaction(
        Array.from({ length: 25 }, (_, index) =>
          database.document.create({
            data: {
              title: `B${String(index).padStart(2, '0')} | notes`,
              ownerId: owner.id,
              state: 'READY',
              versions: {
                create: {
                  number: 1,
                  mediaType: 'text/plain',
                  sizeBytes: 1,
                  sha256: sha256('x'),
                },
              },
            },
          }),
        ),
      )
      const page1 = (
        await routed('get', library).query({ sort: 'title' }).expect(200)
      ).body
      assert.equal(page1.nextCursor, page1.documents.at(-1).id)
      await routed('get', library, visitor)
        .query({ sort: 'title', cursor: page1.nextCursor })
        .expect(404)
      const page2 = (
        await routed('get', library)
          .query({ sort: 'title', cursor: page1.nextCursor })
          .expect(200)
      ).body
      assert.equal(page1.documents[0].id, second.id)
      assert.equal(page2.nextCursor, null)
      assert.equal(page2.documents.at(-1).id, first.id)
      assert.equal(
        new Set([...page1.documents, ...page2.documents].map(({ id }) => id))
          .size,
        27,
      )
      await routed('delete', `${directory}/${folder.id}`).expect(204)
      assert.deepEqual(
        (
          await routed('get', library)
            .query({ folder: 'unfiled', tag: tag.id })
            .expect(200)
        ).body.documents.map(({ id }) => id),
        [first.id],
      )
    },
  )

  await t.test(
    'bounds multipart batches and records successful, rejected and duplicate files independently',
    async () => {
      const upload = `${library}/batch`
      const data = Buffer.from('this file will upload once')
      await api.post(upload).attach('file', data, 'one.txt').expect(401)
      await api
        .post(upload)
        .set('Cookie', owner.cookie)
        .attach('file', data, 'one.txt')
        .expect(403)
      await routed('post', upload).send({ files: [] }).expect(415)
      const before = await database.document.count({
        where: { ownerId: owner.id },
      })
      const tooMany = routed('post', upload)
      for (let index = 0; index < 6; index++)
        tooMany.attach('file', data, `${index}.txt`)
      await tooMany.expect(413)
      await routed('post', upload)
        .attach('file', Buffer.alloc(24 * 1024 * 1024), 'total.txt')
        .expect(413)
      assert.equal(
        await database.document.count({ where: { ownerId: owner.id } }),
        before,
      )
      const response = await routed('post', upload)
        .attach('file', data, 'one.txt')
        .attach('file', Buffer.from('invalid fixture'), 'invalid.txt')
        .attach('file', data, 'same-bytes.txt')
        .attach('file', Buffer.alloc(10 * 1024 * 1024 + 1), 'too-large.txt')
        .attach('file', Buffer.from('a separate good upload'), 'second.txt')
        .expect(200)
      const [saved, invalid, duplicate, large, last] = response.body.items
      assert.equal(saved.status, 'saved')
      assert.equal(last.status, 'saved')
      assert.deepEqual(invalid, { index: 1, status: 'rejected', reason: 422 })
      assert.deepEqual(duplicate, {
        index: 2,
        status: 'duplicate',
        documentId: saved.documentId,
      })
      assert.deepEqual(large, { index: 3, status: 'rejected', reason: 413 })
      assert.equal(
        await database.document.count({ where: { ownerId: owner.id } }),
        before + 2,
      )
      await routed('get', `${library}/${saved.documentId}`, visitor).expect(404)
    },
  )

  const source = await database.sourceDocument.create({
    data: {
      ownerId: owner.id,
      text: 'Private reference text',
      textSha256: sha256('Private reference text'),
      extractionProfile: 'fixture',
      segmentationProfile: 'fixture',
      indexProfile: lexicalProfile,
      provenance: {
        create: {
          title: 'Private notes',
          origin: 'PASTED_TEXT',
          mediaType: 'text/plain',
          fingerprint: sha256('fixture'),
        },
      },
    },
  })

  await t.test(
    'deduplicates batch submissions, scopes progress and maintains the shared active-job budget',
    async () => {
      const selection = {
        batchId: randomUUID(),
        documents: [
          version(first),
          version(other),
          version(first),
          version(second),
        ],
        sourceIds: [source.id],
        filters: { minimumMatchWords: 7 },
      }
      await api.get(batches).expect(401)
      await routed('post', batches)
        .send({ ...selection, documents: Array(6).fill(version(first)) })
        .expect(400)
      await Promise.all(
        Array.from({ length: 2 }, () =>
          routed('post', batches).send(selection).expect(202),
        ),
      )
      await routed('post', batches)
        .send({ ...selection, documents: [version(second)] })
        .expect(409)
      const path = `${batches}/${selection.batchId}`
      const result = (await routed('get', path).expect(200)).body
      assert.deepEqual(
        result.items.map(({ status, reason }) => [status, reason]),
        [
          ['job', undefined],
          ['rejected', 404],
          ['rejected', 409],
          ['job', undefined],
        ],
      )
      assert.equal(result.items[3].title, second.title)
      assert.equal(
        await database.analysisJob.count({ where: { ownerId: owner.id } }),
        2,
      )
      await routed('get', path, visitor).expect(404)
      assert.deepEqual(
        (await routed('get', batches, visitor).expect(200)).body.batches,
        [],
      )
      assert.equal(
        (await routed('get', batches).expect(200)).body.batches[0].itemCount,
        4,
      )
      await database.analysisJob.createMany({
        data: Array.from({ length: 7 }, () => ({
          ownerId: owner.id,
          versionId: second.version.id,
          sourceIds: [source.id],
          settings: {},
        })),
      })
      const next = {
        ...selection,
        batchId: randomUUID(),
        documents: [version(first), version(second)],
      }
      await routed('post', batches).send(next).expect(202)
      const limited = (
        await routed('get', `${batches}/${next.batchId}`).expect(200)
      ).body
      assert.deepEqual(
        limited.items.map(({ status, reason }) => [status, reason]),
        [
          ['job', undefined],
          ['rejected', 429],
        ],
      )
      await routed('post', jobs)
        .send({ ...version(first), sourceIds: [source.id] })
        .expect(429)
      await database.analysisJob.updateMany({
        where: { ownerId: owner.id },
        data: { state: 'CANCELED' },
      })
    },
  )

  await t.test(
    'retrieves the saved configuration and retains old results when a new run is queued',
    async () => {
      const input = {
        ...version(first),
        sourceIds: [source.id],
        filters: {
          minimumMatchWords: 11,
          excludeBibliography: true,
          excludedSourceIds: [source.id],
        },
      }
      const prior = (await routed('post', jobs).send(input).expect(202)).body
        .jobId
      const snapshot = { settings: input.filters, storedEvidence: 'original' }
      await database.analysisJob.update({
        where: { id: prior },
        data: {
          state: 'COMPLETE',
          report: { create: { payload: snapshot } },
        },
      })
      const configuration = `${jobs}/${prior}/configuration`
      const saved = (await routed('get', configuration).expect(200)).body
      assert.deepEqual(saved.references, [
        { id: source.id, title: 'Private notes', kind: 'source' },
      ])
      assert.equal(saved.settings.minimumMatchWords, 11)
      assert.equal(saved.document.version.id, first.version.id)
      assert.equal(saved.connected, null)
      await routed('get', configuration, visitor).expect(404)
      await routed('get', jobs, visitor)
        .query({ documentId: first.id })
        .expect(404)
      const fresh = (
        await routed('post', jobs)
          .send({
            ...input,
            filters: { ...saved.settings, minimumMatchWords: 6 },
          })
          .expect(202)
      ).body.jobId
      assert.notEqual(fresh, prior)
      const history = (
        await routed('get', jobs).query({ documentId: first.id }).expect(200)
      ).body.jobs
      assert.ok(history.some(({ jobId }) => jobId === prior))
      assert.ok(history.some(({ jobId }) => jobId === fresh))
      assert.ok(history.every(({ documentId }) => documentId === first.id))
      assert.deepEqual(
        (
          await database.similarityReport.findUniqueOrThrow({
            where: { jobId: prior },
          })
        ).payload,
        snapshot,
      )
      assert.equal(
        (await routed('get', configuration).expect(200)).body.settings
          .minimumMatchWords,
        11,
      )
      await database.sourceDocument.delete({ where: { id: source.id } })
      const missing = (await routed('get', configuration).expect(200)).body
      assert.equal(missing.unavailableSources, 1)
      assert.deepEqual(missing.references, [])
      assert.deepEqual(missing.settings.excludedSourceIds, [])
      await routed('post', `${jobs}/${fresh}/cancel`).expect(200)
    },
  )
}
