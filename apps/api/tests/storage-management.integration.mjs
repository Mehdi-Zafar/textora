import assert from 'node:assert/strict'
import { Buffer } from 'node:buffer'
import { execFile } from 'node:child_process'
import { randomBytes, randomUUID } from 'node:crypto'
import {
  mkdtemp,
  readdir,
  realpath,
  rm,
  utimes,
  writeFile,
} from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import process from 'node:process'
import { setTimeout as delay } from 'node:timers/promises'
import { fileURLToPath, URL } from 'node:url'
import { promisify } from 'node:util'
import { Router } from 'express'
import request from 'supertest'
import { adminRoutes } from '../dist/admin-routes.js'
import { analysisRoutes } from '../dist/analysis-routes.js'
import { createApp } from '../dist/app.js'
import { authRoutes } from '../dist/auth.js'
import { loadConfig } from '../dist/config.js'
import { connectDatabase } from '../dist/database.js'
import { documentRoutes } from '../dist/document-routes.js'
import { createUploadHandlers } from '../dist/document-upload.js'
import { DocumentStore } from '../dist/documents.js'
import { sha256 } from '../dist/hash.js'
import { createLogger } from '../dist/logger.js'
import { runMaintenance } from '../dist/maintenance.js'
import { LimitError } from '../dist/quotas.js'
import { SourceRepository } from '../dist/source-repository.js'
import { sourceRoutes } from '../dist/source-routes.js'
import { LocalBlobStorage, StorageError } from '../dist/storage.js'
import { startMaintenance } from '../../worker/dist/maintenance.js'

const origin = 'http://127.0.0.1:5173'
const limits = { storageBytes: 100, documents: 3, sources: 1, activeJobs: 1 }
const text = (length) => 'word '.repeat(length / 5)
const metadata = { title: 'Private quota title', mediaType: 'text/plain' }
const hour = 3_600_000
const ago = (milliseconds) => new Date(Date.now() - milliseconds)

export async function verifyStorageManagement(t, databaseUrl) {
  const database = connectDatabase(databaseUrl)
  const root = await mkdtemp(join(await realpath(tmpdir()), 'textora-limits-'))
  t.after(async () => {
    await database.$disconnect()
    await rm(root, { recursive: true, force: true })
  })
  const storage = new LocalBlobStorage(root)
  const documents = new DocumentStore(database, storage, limits)
  const upload = createUploadHandlers(async (_mediaType, data) => ({
    profile: 'textora-extraction-v1',
    status: 'ready',
    text: data.toString(),
    normalizedText: data.toString(),
    mapping: [],
    paragraphs: [[0, data.toString().length]],
    sentences: [],
    pages: [],
    headings: [],
    quotations: [],
    citations: [],
    bibliography: null,
    statistics: { words: 1, characters: data.toString().length },
  }))
  const { discovery } = loadConfig({})
  const routes = Router()
    .use(
      '/v1/auth',
      await authRoutes(database, origin, storage, {
        limits,
        retentionDays: 30,
      }),
    )
    .use(
      '/v1/documents',
      documentRoutes(database, storage, origin, upload, limits),
    )
    .use(
      '/v1/sources',
      sourceRoutes(database, origin, upload, undefined, limits),
    )
    .use(
      '/v1/analysis-jobs',
      analysisRoutes(
        database,
        origin,
        true,
        [],
        undefined,
        undefined,
        undefined,
        limits.activeJobs,
      ),
    )
    .use('/v1/admin', adminRoutes(database, origin, discovery, {}))
  const api = request(createApp(createLogger('silent'), routes))

  async function account(name, fields) {
    const token = randomBytes(32).toString('base64url')
    const { id } = await database.user.create({
      data: {
        email: `${name}-limits@example.test`,
        passwordHash: 'fixture',
        ...fields,
        sessions: {
          create: { tokenHash: sha256(token), expiresAt: ago(-hour) },
        },
      },
    })
    const as = (operation) =>
      operation.set('Cookie', `textora_session=${token}`)
    return {
      id,
      get: (path) => as(api.get(path)),
      post: (path) => as(api.post(path)).set('Origin', origin),
      delete: (path) => as(api.delete(path)).set('Origin', origin),
    }
  }
  const files = async () => (await readdir(root)).sort()
  const paste = (user, length, path = '/v1/documents') =>
    user.post(path).send({ title: metadata.title, text: text(length) })
  const usage = async (user) =>
    (await user.get('/v1/auth/account/usage').expect(200)).body
  const maintain = (options = {}, store = storage) =>
    runMaintenance(database, store, options)

  await t.test('enforces stored amounts per account', async () => {
    const owner = await account('owner')
    const other = await account('other')
    await api.get('/v1/auth/account/usage').expect(401)
    const created = (await paste(owner, 60).expect(201)).body.document
    const versions = `/v1/documents/${created.id}/versions`
    const addVersion = (length) =>
      owner.post(versions).attach('file', Buffer.from(text(length)), {
        filename: 'revision.txt',
        contentType: 'text/plain',
      })
    await addVersion(40).expect(201)
    assert.deepEqual(await usage(owner), {
      storageBytes: { used: 100, limit: 100 },
      documents: { used: 1, limit: 3 },
      sources: { used: 0, limit: 1 },
      activeAnalyses: { used: 0, limit: 1 },
      analysisRetentionDays: 30,
    })

    const stored = await files()
    const version = await addVersion(5).expect(409)
    assert.equal(version.body.error.code, 'STORAGE_LIMIT_REACHED')
    const document = await paste(owner, 5).expect(409)
    assert.equal(document.body.error.code, 'STORAGE_LIMIT_REACHED')
    const batch = await owner
      .post('/v1/documents/batch')
      .attach('file', Buffer.from(text(5)), {
        filename: 'batch.txt',
        contentType: 'text/plain',
      })
      .expect(200)
    assert.deepEqual(batch.body.items, [
      { index: 0, status: 'rejected', reason: 409 },
    ])
    assert.deepEqual(await files(), stored)
    assert.equal((await usage(other)).storageBytes.used, 0)

    await owner.delete(`/v1/documents/${created.id}`).expect(204)
    assert.equal((await usage(owner)).storageBytes.used, 0)
    for (let index = 0; index < 3; index++) await paste(owner, 5).expect(201)
    const count = await paste(owner, 5).expect(409)
    assert.equal(count.body.error.code, 'DOCUMENT_LIMIT_REACHED')
    await paste(other, 100).expect(201)
  })

  await t.test('concurrent uploads cannot jointly exceed a limit', async () => {
    const owner = await account('concurrent')
    // Every write must queue on the account row before any of them may proceed.
    const compete = async (start) => {
      let operations
      await database.$transaction(
        async (tx) => {
          await tx.$queryRaw`SELECT id FROM "User" WHERE id = ${owner.id}::uuid FOR UPDATE`
          operations = Promise.allSettled(start())
          const deadline = Date.now() + 5_000
          for (;;) {
            const [{ waiting }] = await database.$queryRaw`
              SELECT count(*)::int AS waiting FROM pg_locks waiter
              JOIN pg_stat_activity activity USING (pid)
              WHERE NOT waiter.granted AND activity.datname = current_database()
                AND activity.query LIKE '%"passwordHash"%FOR UPDATE%'`
            if (waiting === 6) return
            assert.ok(Date.now() < deadline, `${waiting} of 6 writes waited`)
            await delay(20)
          }
        },
        { timeout: 10_000 },
      )
      return operations
    }
    const settle = async (start) => {
      const outcomes = await compete(start)
      for (const { status, reason } of outcomes)
        if (status === 'rejected') assert.ok(reason instanceof LimitError)
      return outcomes.filter(({ status }) => status === 'fulfilled')
    }
    const saved = await settle(() =>
      Array.from({ length: 6 }, () =>
        documents.create(owner.id, metadata, Buffer.from(text(40))),
      ),
    )
    assert.equal(saved.length, 2)
    const extraction = { profile: 'textora-extraction-v1', status: 'empty' }
    const revised = await settle(() =>
      Array.from({ length: 6 }, (_value, index) =>
        documents.addVersion(
          owner.id,
          saved[index % 2].value.id,
          'text/plain',
          Buffer.from(text(10)),
          extraction,
        ),
      ),
    )
    assert.equal(revised.length, 2)
    assert.equal((await usage(owner)).storageBytes.used, 100)
    const repository = new SourceRepository(database, limits)
    const imported = await settle(() =>
      Array.from({ length: 6 }, (_value, index) => {
        const content = text(5 * (index + 1))
        return repository.create(owner.id, {
          text: content,
          extractionProfile: extraction.profile,
          segmentationProfile: 'paragraphs-v1',
          passages: [[0, content.length]],
          provenance: { origin: 'PASTED_TEXT', title: metadata.title },
        })
      }),
    )
    assert.equal(imported.length, 1)
  })

  await t.test('limits, reuses and deletes private sources', async () => {
    const owner = await account('sources')
    const other = await account('sources-other')
    const { document } = (await paste(owner, 20).expect(201)).body
    const imported = await paste(owner, 30, '/v1/sources').expect(201)
    const { sourceId } = imported.body
    await paste(owner, 30, '/v1/sources').expect(200)
    const refused = await paste(owner, 35, '/v1/sources').expect(409)
    assert.equal(refused.body.error.code, 'SOURCE_LIMIT_REACHED')

    const analyze = () =>
      owner.post('/v1/analysis-jobs').send({
        documentId: document.id,
        versionId: document.version.id,
        sourceIds: [sourceId],
      })
    const { jobId } = (await analyze().expect(202)).body
    await analyze().expect(429)
    assert.equal((await usage(owner)).activeAnalyses.used, 1)

    const path = `/v1/sources/${sourceId}`
    await api.delete(path).set('Origin', origin).expect(401)
    await owner
      .delete(path)
      .set('Origin', 'https://example.invalid')
      .expect(403)
    await other.delete(path).expect(404)
    await owner.delete('/v1/sources/not-an-id').expect(404)
    await owner.delete(path).expect(204)
    await owner.delete(path).expect(404)
    await owner.get(`/v1/analysis-jobs/${jobId}`).expect(404)
    assert.equal(await database.sourcePassage.count({ where: { sourceId } }), 0)
    await owner.get(`/v1/documents/${document.id}`).expect(200)
    await paste(owner, 35, '/v1/sources').expect(201)
  })

  await t.test(
    'collects interrupted work and leaves active and unknown files alone',
    async () => {
      const owner = await account('cleanup')
      const operator = await account('operator', { isAdmin: true })
      const store = new DocumentStore(database, storage)
      const create = () =>
        store.create(owner.id, metadata, Buffer.from(text(10)))
      const [kept, stale, recent, deleting, blocked] = [
        await create(),
        await create(),
        await create(),
        await create(),
        await create(),
      ]
      const state = (document, data) =>
        database.document.update({ where: { id: document.id }, data })
      await state(stale, { state: 'STAGING', createdAt: ago(2 * hour) })
      await state(recent, { state: 'STAGING' })
      await state(deleting, { state: 'DELETING' })
      await state(blocked, { state: 'DELETING' })

      const reserve = async (createdAt) => {
        const { id } = await database.documentVersionUpload.create({
          data: { documentId: kept.id, sizeBytes: 5, createdAt },
        })
        await storage.put(id, Buffer.from(text(5)))
        return id
      }
      const abandoned = await reserve(ago(2 * hour))
      const reserved = await reserve(new Date())
      const leaving = await account('leaving', {
        deletionStartedAt: ago(2 * hour),
      })
      const leavingVersion = randomUUID()
      await storage.put(leavingVersion, Buffer.from(text(5)))
      await database.document.create({
        data: {
          ownerId: leaving.id,
          title: metadata.title,
          state: 'READY',
          versions: {
            create: {
              id: leavingVersion,
              number: 1,
              mediaType: 'text/plain',
              sizeBytes: 5,
              sha256: 'a'.repeat(64),
            },
          },
        },
      })
      const justLeft = await account('just-left', {
        deletionStartedAt: new Date(),
      })
      const expiredSession = sha256(randomUUID())
      await database.session.create({
        data: {
          tokenHash: expiredSession,
          userId: owner.id,
          expiresAt: ago(1000),
        },
      })
      const cached = {
        text: 'licensed',
        textSha256: 'b'.repeat(64),
        contentSha256: 'c'.repeat(64),
        license: 'CC BY 4.0',
        extractionProfile: 'fixture',
        retrievedAt: ago(48 * hour),
      }
      await database.externalSourceCache.createMany({
        data: [
          { ...cached, url: 'https://example.test/old', expiresAt: ago(1) },
          { ...cached, url: 'https://example.test/new', expiresAt: ago(-hour) },
        ],
      })
      const unknown = [randomUUID(), randomUUID(), randomUUID()]
      for (const id of unknown) await storage.put(id, Buffer.from(text(5)))
      for (const id of unknown.slice(0, 2))
        await utimes(join(root, `${id}.blob`), ago(2 * hour), ago(2 * hour))
      await writeFile(join(root, 'operator-notes.txt'), 'keep')
      await utimes(
        join(root, 'operator-notes.txt'),
        ago(2 * hour),
        ago(2 * hour),
      )

      const before = await files()
      const runs = await database.maintenanceRun.count()
      const preview = await maintain({ dryRun: true, removeUnknownFiles: 2 })
      assert.equal(preview.complete, true)
      assert.equal(preview.files.unknown, 2)
      assert.equal(preview.files.unknownBytes, 10)
      assert.ok(preview.removed.interruptedDeletions >= 2)
      assert.ok(preview.removed.interruptedUploads >= 1)
      assert.ok(preview.removed.interruptedAccountDeletions >= 1)
      assert.equal(preview.removed.retainedAnalyses, undefined)
      assert.deepEqual(await files(), before)
      assert.equal(await database.maintenanceRun.count(), runs)

      // An upload that is writing its file keeps its record and file throughout.
      const writing = Promise.withResolvers()
      const release = Promise.withResolvers()
      const uploading = new DocumentStore(database, {
        read: (id, size) => storage.read(id, size),
        remove: (id) => storage.remove(id),
        async put(id, data) {
          await storage.put(id, data)
          writing.resolve()
          await release.promise
        },
      }).create(owner.id, metadata, Buffer.from(text(5)))
      await writing.promise
      const failing = {
        list: () => storage.list(),
        put: (id, data) => storage.put(id, data),
        read: (id, size) => storage.read(id, size),
        async remove(id) {
          if (id === blocked.version.id) throw new StorageError()
          await storage.remove(id)
        },
      }
      const partial = await maintain({}, failing)
      release.resolve()
      const uploaded = await uploading
      assert.equal(partial.complete, false)
      assert.deepEqual(partial.failed, ['interruptedDeletions'])

      const exists = async (id) =>
        (await files()).includes(`${id}.blob`) &&
        (await database.documentVersion.count({ where: { id } })) === 1
      for (const id of [
        kept.version.id,
        recent.version.id,
        blocked.version.id,
        uploaded.version.id,
      ])
        assert.equal(await exists(id), true)
      const remaining = await files()
      for (const id of [
        stale.version.id,
        deleting.version.id,
        abandoned,
        leavingVersion,
      ])
        assert.ok(!remaining.includes(`${id}.blob`))
      for (const id of [reserved, ...unknown])
        assert.ok(remaining.includes(`${id}.blob`))
      assert.ok(remaining.includes('operator-notes.txt'))
      assert.equal(
        await database.documentVersionUpload.count({
          where: { id: { in: [abandoned, reserved] } },
        }),
        1,
      )
      assert.equal(await database.user.count({ where: { id: leaving.id } }), 0)
      assert.equal(await database.user.count({ where: { id: justLeft.id } }), 1)
      assert.equal(
        await database.session.count({ where: { tokenHash: expiredSession } }),
        0,
      )
      assert.deepEqual(
        (
          await database.externalSourceCache.findMany({
            where: { url: { startsWith: 'https://example.test/' } },
            select: { url: true },
          })
        ).map(({ url }) => url),
        ['https://example.test/new'],
      )

      const health = async () => {
        const response = await operator.get('/v1/admin/health').expect(200)
        for (const value of [owner.id, kept.id, unknown[0], metadata.title])
          assert.ok(!response.text.includes(value))
        return response.body
      }
      await owner.get('/v1/admin/health').expect(403)
      const incomplete = await health()
      assert.equal(incomplete.maintenance.complete, false)
      assert.equal(incomplete.maintenance.unknownFiles, 2)
      assert.ok(incomplete.stored.documents >= 3)
      assert.ok(incomplete.stored.documentBytes >= 30)

      const retried = await maintain()
      assert.equal(retried.complete, true)
      assert.equal(await exists(blocked.version.id), false)
      const recovered = (await health()).maintenance
      assert.equal(recovered.complete, true)
      assert.equal(recovered.lastRunAt, recovered.lastCompleteAt)

      const settled = await files()
      const repeated = await maintain()
      assert.equal(repeated.complete, true)
      assert.ok(Object.values(repeated.removed).every((count) => count === 0))
      const mismatch = await maintain({ removeUnknownFiles: 1 })
      assert.deepEqual(mismatch.failed, ['unknownFiles'])
      assert.deepEqual(await files(), settled)
      const cleared = await maintain({ removeUnknownFiles: 2 })
      assert.equal(cleared.files.removed, 2)
      assert.deepEqual(
        settled.filter(
          (name) => !unknown.slice(0, 2).includes(name.slice(0, -5)),
        ),
        await files(),
      )
      const unconfigured = await maintain({}, undefined)
      assert.equal(unconfigured.complete, true)
    },
  )

  await t.test('applies retention only when configured', async () => {
    const owner = await account('retention')
    const { version } = await new DocumentStore(database, storage).create(
      owner.id,
      metadata,
      Buffer.from(text(10)),
    )
    const day = 24 * hour
    const job = async (state, age, report) => {
      const { id } = await database.analysisJob.create({
        data: {
          ownerId: owner.id,
          versionId: version.id,
          sourceIds: [],
          settings: {},
          state,
          updatedAt: ago(age),
          report: report && {
            create: {
              payload: {},
              shares: {
                create: {
                  tokenHash: sha256(randomUUID()),
                  summary: {},
                  expiresAt: ago(-hour),
                },
              },
              referenceVerifications: {
                create: { referenceIndex: 0, result: {} },
              },
            },
          },
        },
      })
      return id
    }
    const expired = [
      await job('COMPLETE', 10 * day + 60_000, true),
      await job('PARTIAL', 11 * day, true),
      await job('FAILED', 11 * day),
      await job('CANCELED', 11 * day),
    ]
    const current = [
      await job('COMPLETE', 10 * day - 60_000, true),
      await job('QUEUED', 11 * day),
    ]
    const batch = async (jobId) => {
      const id = randomUUID()
      await database.analysisBatch.create({
        data: {
          ownerId: owner.id,
          id,
          fingerprint: 'd'.repeat(64),
          outcomes: [{ jobId }, { reason: 429 }],
          createdAt: ago(12 * day),
        },
      })
      return id
    }
    await batch(expired[0])
    const keptBatch = await batch(current[0])
    const remaining = async () =>
      (
        await database.analysisJob.findMany({ where: { ownerId: owner.id } })
      ).map(({ id }) => id)

    await maintain()
    assert.equal((await remaining()).length, 6)
    const preview = await maintain({ retentionDays: 10, dryRun: true })
    assert.ok(preview.removed.retainedAnalyses >= 4)
    assert.equal((await remaining()).length, 6)
    const applied = await maintain({ retentionDays: 10 })
    assert.equal(applied.complete, true)
    assert.deepEqual((await remaining()).sort(), current.sort())
    const where = { jobId: { in: [...expired, ...current] } }
    assert.equal(await database.similarityReport.count({ where }), 1)
    assert.equal(await database.reportShare.count({ where }), 1)
    assert.equal(await database.referenceVerification.count({ where }), 1)
    assert.deepEqual(
      (
        await database.analysisBatch.findMany({ where: { ownerId: owner.id } })
      ).map(({ id }) => id),
      [keptBatch],
    )
    assert.equal(
      await database.documentVersion.count({ where: { id: version.id } }),
      1,
    )
  })

  await t.test('runs from the operator command', async () => {
    const run = (...args) =>
      promisify(execFile)(
        process.execPath,
        [
          fileURLToPath(new URL('../dist/maintenance-cli.js', import.meta.url)),
          ...args,
        ],
        {
          env: {
            ...process.env,
            DATABASE_URL: databaseUrl,
            TEXTORA_STORAGE_DIR: root,
          },
        },
      )
    const runs = await database.maintenanceRun.findFirst({
      orderBy: { id: 'desc' },
    })
    const preview = JSON.parse((await run('--dry-run')).stdout)
    assert.equal(preview.dryRun, true)
    assert.equal(preview.complete, true)
    const latest = () =>
      database.maintenanceRun.findFirst({ orderBy: { id: 'desc' } })
    assert.equal((await latest()).id, runs.id)
    assert.equal(JSON.parse((await run()).stdout).complete, true)
    assert.ok((await latest()).id > runs.id)
    for (const argument of ['--remove-unknown-files=all', '--everything'])
      await assert.rejects(run(argument), (error) => {
        assert.equal(error.code, 1)
        assert.match(error.stderr, /^Maintenance could not run\./)
        assert.ok(!error.stderr.includes(databaseUrl))
        return true
      })
    await assert.rejects(run('--remove-unknown-files=9999'), { code: 1 })
  })

  await t.test(
    'repeats hourly and retries sooner after a failure',
    async (t) => {
      t.mock.timers.enable({ apis: ['setTimeout'] })
      const outcomes = [
        async () => ({ complete: true, failed: [] }),
        async () => ({ complete: false, failed: ['expiredSessions'] }),
        async () => {
          throw new Error('Database unavailable')
        },
        async () => ({ complete: true, failed: [] }),
      ]
      let runs = 0
      const settle = async () => {
        for (let turn = 0; turn < 10; turn++) await Promise.resolve()
      }
      const stop = startMaintenance(
        () => outcomes[runs++](),
        createLogger('silent'),
      )
      await settle()
      assert.equal(runs, 1)
      t.mock.timers.tick(hour - 1)
      assert.equal(runs, 1)
      t.mock.timers.tick(1)
      await settle()
      assert.equal(runs, 2)
      t.mock.timers.tick(5 * 60_000)
      await settle()
      assert.equal(runs, 3)
      t.mock.timers.tick(5 * 60_000)
      await settle()
      assert.equal(runs, 4)
      await stop()
      t.mock.timers.tick(2 * hour)
      assert.equal(runs, 4)
    },
  )
}
