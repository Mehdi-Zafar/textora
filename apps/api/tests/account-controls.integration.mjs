import assert from 'node:assert/strict'
import { Buffer } from 'node:buffer'
import { randomUUID } from 'node:crypto'
import { lstat, mkdtemp, realpath, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { Router } from 'express'
import request from 'supertest'
import { analysisRoutes } from '../dist/analysis-routes.js'
import { createApp } from '../dist/app.js'
import { authRoutes } from '../dist/auth.js'
import { connectDatabase } from '../dist/database.js'
import { DocumentStore } from '../dist/documents.js'
import { sha256 } from '../dist/hash.js'
import { createLogger } from '../dist/logger.js'
import { reportShareAccess } from '../dist/report-shares.js'
import { scoreFilters } from '../dist/similarity-score.js'
import { LocalBlobStorage, StorageError } from '../dist/storage.js'

const origin = 'http://127.0.0.1:5173'
const password = 'initial workspace fixture password'
const nextPassword = 'new workspace fixture password'
const resetPassword = 'reset workspace fixture password'

export async function verifyAccountControls(t, databaseUrl) {
  const database = connectDatabase(databaseUrl)
  const root = await mkdtemp(join(await realpath(tmpdir()), 'textora-account-'))
  t.after(async () => {
    await database.$disconnect()
    await rm(root, { recursive: true, force: true })
  })
  const local = new LocalBlobStorage(root)
  let failRemoval = false
  const storage = {
    put: local.put.bind(local),
    read: local.read.bind(local),
    async remove(id) {
      if (failRemoval) throw new StorageError()
      await local.remove(id)
    },
  }
  const documents = new DocumentStore(database, storage)
  const routes = Router()
    .use('/v1/auth', await authRoutes(database, origin, storage))
    .use('/v1/analysis-jobs', analysisRoutes(database, origin, true))
    .use('/v1/report-shares', reportShareAccess(database, origin))
  const api = request(createApp(createLogger('silent'), routes))
  const account = '/v1/auth/account'
  const email = 'phase-i-owner@example.test'
  const stranger = 'phase-i-stranger@example.test'
  const post = (path) => api.post(path).set('Origin', origin)
  const login = async (email, password) =>
    (
      await post('/v1/auth/login').send({ email, password }).expect(200)
    ).headers['set-cookie'][0].split(';')[0]
  const as = (r, cookie) => r.set('Cookie', cookie)
  for (const address of [email, stranger]) {
    await post('/v1/auth/register')
      .send({ email: address, password })
      .expect(202)
  }
  let ownerCookie = await login(email, password)
  const oldSession = await login(email, password)
  const foreignCookie = await login(stranger, password)
  const owner = await database.user.findUniqueOrThrow({ where: { email } })
  const foreign = await database.user.findUniqueOrThrow({
    where: { email: stranger },
  })
  const read = (path) => as(api.get(path), ownerCookie)
  const write = (path) => as(post(path), ownerCookie)
  const patch = () =>
    as(api.patch(`${account}/settings`), ownerCookie).set('Origin', origin)
  const original = Buffer.from(
    'Field team recorded seven levels of water.',
    'utf8',
  )
  const metadata = { title: 'Private submission name', mediaType: 'text/plain' }
  const submitted = await documents.create(owner.id, metadata, original)
  const foreignDoc = await documents.create(
    foreign.id,
    { ...metadata, title: 'Stranger private content' },
    original,
  )

  await t.test(
    'updates profile and isolates opt-in notification outcomes',
    async () => {
      await api.get(`${account}/settings`).expect(401)
      await read(`${account}/settings`).expect(200, {
        displayName: null,
        analysisNotifications: false,
        recoveryConfigured: false,
      })
      await as(api.patch(`${account}/settings`), ownerCookie)
        .send({
          displayName: 'Private profile',
          analysisNotifications: true,
        })
        .expect(403)
      await patch()
        .send({ displayName: ' Private profile ', analysisNotifications: true })
        .expect(200, {
          displayName: 'Private profile',
          analysisNotifications: true,
          recoveryConfigured: false,
        })
    },
  )

  const settings = scoreFilters.parse({})
  const wordRanges = [...original.toString().matchAll(/\p{L}+/gu)].map(
    ({ index, 0: word }) => [index, index + word.length],
  )
  const sourceId = randomUUID()
  const payload = {
    profile: 'local-similarity-report-v1',
    documentId: submitted.id,
    versionId: submitted.version.id,
    submittedTitle: metadata.title,
    submittedFileSha256: sha256(original),
    extractionProfile: 'textora-extraction-v1',
    algorithms: {
      exact: 'exact-alignment-v2',
      nearExact: 'near-exact-alignment-v1',
    },
    settings,
    scoreText: { wordRanges, quotations: [], bibliography: null },
    coverage: { requestedSources: 1, comparedSources: 1, completeSources: 1 },
    sources: [
      {
        sourceId,
        provenance: {
          title: 'Private comparison source',
          origin: 'PASTED_TEXT',
          license: null,
        },
        coverage: { exact: 'complete', nearExact: 'complete' },
        exact: {
          sourceWordCount: wordRanges.length,
          matches: [
            {
              wordCount: wordRanges.length,
              submittedWordStart: 0,
              submitted: [0, original.length - 1],
              source: [0, original.length - 1],
              submittedEvidence: {
                text: original.toString().slice(0, -1),
                truncated: false,
              },
              sourceEvidence: {
                text: original.toString().slice(0, -1),
                truncated: false,
              },
            },
          ],
        },
        nearExact: null,
      },
    ],
  }
  await database.sourceDocument.create({
    data: {
      id: sourceId,
      ownerId: owner.id,
      text: original.toString(),
      textSha256: sha256(original),
      extractionProfile: 'fixture',
      segmentationProfile: 'fixture',
    },
  })
  const job = await database.analysisJob.create({
    data: {
      ownerId: owner.id,
      versionId: submitted.version.id,
      sourceIds: [sourceId],
      settings,
      state: 'COMPLETE',
      report: { create: { payload } },
    },
  })
  await database.analysisJob.create({
    data: {
      ownerId: foreign.id,
      versionId: foreignDoc.version.id,
      sourceIds: [],
      settings,
      state: 'FAILED',
    },
  })
  const reportPath = `/v1/analysis-jobs/${job.id}/report`
  const grants = `${reportPath}/shares`
  const filtered = { minimumMatchWords: 8 }
  let retainedShare
  await t.test(
    'matches current filters in each export and authorizes attachments',
    async () => {
      const view = await write(`${reportPath}/view`).send(filtered).expect(200)
      for (const format of ['json', 'csv', 'html', 'print']) {
        const path = `${reportPath}/export/${format}`
        const output = await write(path)
          .send({ filters: filtered })
          .expect(200)
          .expect('Cache-Control', 'no-store')
        assert.match(output.headers['content-disposition'], /^attachment;/u)
        assert.doesNotMatch(output.text, /Field team recorded/u)
        if (format === 'json') {
          assert.deepEqual(output.body.score, view.body.score)
          assert.equal(output.body.sources[0].eligibleMatches, 0)
          const saved = await write(path).send({}).expect(200)
          assert.equal(saved.body.score.matchedWords, 7)
          assert.equal(
            saved.body.sources[0].samples[0].sourceExcerpt,
            original.toString().slice(0, -1),
          )
        }
        await post(path).send({}).expect(401)
        await as(post(path), foreignCookie).send({}).expect(404)
        await as(api.post(path), ownerCookie).send({}).expect(403)
      }
    },
  )

  await t.test(
    'opens only a filtered summary and enforces expiry, revocation and grant ownership',
    async () => {
      const issue = () =>
        write(grants)
          .send({ filters: filtered, acknowledge: true, hours: 1 })
          .expect(201)
      const open = (token) => post('/v1/report-shares/open').send({ token })
      const first = (await issue()).body
      const shared = await open(first.token)
        .expect(200)
        .expect('Cache-Control', 'no-store')
      assert.equal(shared.body.summary.score.matchedWords, 0)
      assert.equal(shared.body.summary.filters.minimumMatchWords, 8)
      assert.doesNotMatch(
        shared.text,
        /Private submission|Private comparison|sourceId|jobId|excerpts|documentId/u,
      )
      const listed = await read(grants).expect(200)
      assert.deepEqual(listed.body.shares, [first.share])
      assert.doesNotMatch(listed.text, new RegExp(first.token, 'u'))
      await as(api.get(grants), foreignCookie).expect(404)
      const revoke = (cookie) =>
        as(api.delete(`${grants}/${first.share.id}`), cookie).set(
          'Origin',
          origin,
        )
      await revoke(foreignCookie).expect(404)
      await revoke(ownerCookie).expect(204)
      await open(first.token).expect(404)
      const expired = (await issue()).body
      await database.reportShare.update({
        where: { id: expired.share.id },
        data: { expiresAt: new Date(0) },
      })
      await open(expired.token).expect(404)
      await open('invalid').expect(404)
      retainedShare = (await issue()).body
      await api
        .post('/v1/report-shares/open')
        .send({ token: retainedShare.token })
        .expect(403)
    },
  )

  await t.test(
    'exports private data, limits notifications and revokes credentials on changes',
    async () => {
      const listing = await read(`${account}/notifications`).expect(200)
      assert.deepEqual(
        listing.body.notifications.map(({ jobId, unread }) => [jobId, unread]),
        [[job.id, true]],
      )
      await as(api.get(`${account}/notifications`), foreignCookie)
        .expect(200)
        .expect(({ body }) => assert.deepEqual(body.notifications, []))
      await write(`${account}/notifications/read`)
        .send({ through: listing.body.through })
        .expect(204)
      assert.equal(
        (await read(`${account}/notifications`).expect(200)).body
          .notifications[0].unread,
        false,
      )

      const exportData = await read(`${account}/export`)
        .expect(200)
        .expect('Cache-Control', 'no-store')
      assert.equal(exportData.body.format, 'textora-account-export-v1')
      const version = exportData.body.records.find(
        ({ kind }) => kind === 'version',
      )
      assert.deepEqual(
        Buffer.from(version.data.originalBase64, 'base64'),
        original,
      )
      assert.doesNotMatch(
        exportData.text,
        /Stranger private content|passwordHash|tokenHash|recoveryHash/u,
      )
      assert.doesNotMatch(exportData.text, new RegExp(retainedShare.token, 'u'))
      await api.get(`${account}/export`).expect(401)

      const initialCode = (
        await write(`${account}/recovery-code`).send({ password }).expect(201)
      ).body.code
      await write(`${account}/password`)
        .send({ password, newPassword: nextPassword })
        .expect(204)
      for (const cookie of [oldSession, ownerCookie])
        await as(api.get('/v1/auth/me'), cookie).expect(401)
      const reset = (recoveryCode) =>
        post('/v1/auth/reset-password').send({
          email,
          recoveryCode,
          newPassword: resetPassword,
        })
      await reset(initialCode).expect(400)
      ownerCookie = await login(email, nextPassword)
      const code = (
        await write(`${account}/recovery-code`)
          .send({ password: nextPassword })
          .expect(201)
      ).body.code
      assert.equal(
        (await database.user.findUnique({ where: { id: owner.id } }))
          .recoveryHash,
        sha256(code),
      )
      await reset(code).expect(204)
      await reset(code).expect(400)
      await read('/v1/auth/me').expect(401)
      await post('/v1/auth/login')
        .send({ email, password: nextPassword })
        .expect(401)
      ownerCookie = await login(email, resetPassword)
    },
  )

  await t.test(
    'resumes interrupted deletion and removes blobs, private rows and grant access',
    async () => {
      const staged = await database.documentVersionUpload.create({
        data: { documentId: submitted.id },
      })
      await local.put(staged.id, original)
      const remove = () =>
        as(api.delete(account), ownerCookie)
          .set('Origin', origin)
          .send({ confirmation: 'DELETE', password: resetPassword })
      failRemoval = true
      await remove().expect(503)
      assert.equal(
        (await read('/v1/auth/me').expect(200)).body.user.deletionPending,
        true,
      )
      await read(`${account}/settings`).expect(401)
      await read(reportPath).expect(401)
      await post('/v1/report-shares/open')
        .send({ token: retainedShare.token })
        .expect(404)
      failRemoval = false
      await remove().expect(204)
      await read('/v1/auth/me').expect(401)
      await post('/v1/auth/login')
        .send({ email, password: resetPassword })
        .expect(401)
      await post('/v1/report-shares/open')
        .send({ token: retainedShare.token })
        .expect(404)
      assert.equal(await database.user.count({ where: { id: owner.id } }), 0)
      assert.equal(
        await database.analysisJob.count({ where: { id: job.id } }),
        0,
      )
      assert.equal(
        await database.sourceDocument.count({ where: { id: sourceId } }),
        0,
      )
      assert.equal(
        await database.reportShare.count({ where: { jobId: job.id } }),
        0,
      )
      for (const id of [submitted.version.id, staged.id]) {
        await assert.rejects(lstat(join(root, `${id}.blob`)), {
          code: 'ENOENT',
        })
      }
      assert.deepEqual(
        await documents.content(
          foreign.id,
          foreignDoc.id,
          foreignDoc.version.id,
        ),
        original,
      )
    },
  )
}
