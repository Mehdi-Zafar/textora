import assert from 'node:assert/strict'
import { randomBytes } from 'node:crypto'
import { Router } from 'express'
import request from 'supertest'
import { changeAdminAccess } from '../dist/admin-access.js'
import { adminRoutes } from '../dist/admin-routes.js'
import { analysisRoutes } from '../dist/analysis-routes.js'
import { createApp } from '../dist/app.js'
import { authRoutes } from '../dist/auth.js'
import { loadConfig } from '../dist/config.js'
import { connectDatabase } from '../dist/database.js'
import { sha256 } from '../dist/hash.js'
import { createLogger } from '../dist/logger.js'
import {
  providerObserver,
  writeWorkerHeartbeat,
} from '../dist/operational-health.js'

const origin = 'http://127.0.0.1:5173'
const health = '/v1/admin/health'

export async function verifyAdministration(t, databaseUrl) {
  const database = connectDatabase(databaseUrl)
  t.after(() => database.$disconnect())
  let storageProbe = async () => true
  const { discovery } = loadConfig({
    TEXTORA_CONNECTED_DISCOVERY: 'true',
    TEXTORA_CROSSREF_ENABLED: 'true',
    TEXTORA_EUROPE_PMC_ENABLED: 'true',
  })
  const routes = Router()
    .use('/v1/auth', await authRoutes(database, origin))
    .use('/v1/analysis-jobs', analysisRoutes(database, origin, false))
    .use(
      '/v1/admin',
      adminRoutes(database, origin, discovery, {
        storage: () => storageProbe(),
        analyzer: async () => {
          throw new Error('Internal analyzer diagnostics')
        },
      }),
    )
  const api = request(createApp(createLogger('silent'), routes))
  async function account(email, fields) {
    const token = randomBytes(32).toString('base64url')
    const { id } = await database.user.create({
      data: {
        email,
        passwordHash: 'private-password-hash',
        ...fields,
        sessions: {
          create: {
            tokenHash: sha256(token),
            expiresAt: new Date(Date.now() + 60_000),
          },
        },
      },
    })
    return { id, cookie: `textora_session=${token}` }
  }
  const operator = await account('operator-admin@example.test')
  const member = await account('regular-admin-test@example.test')
  const deleting = await account('deleting-admin@example.test', {
    isAdmin: true,
    deletionStartedAt: new Date(),
  })
  const read = (session = operator, path = health) =>
    api.get(path).set('Cookie', session.cookie)
  await t.test(
    'requires a current administrator session and provisions roles locally',
    async () => {
      await api.get(health).expect(401)
      await read().expect(403)
      await read(member).expect(403)
      await read(deleting).expect(401)
      await api
        .post('/v1/auth/register')
        .set('Origin', origin)
        .send({
          email: 'role-injection@example.test',
          password: 'long enough to register',
          isAdmin: true,
        })
        .expect(400)
      assert.equal(await changeAdminAccess(database, deleting.id, true), false)
      const grants = await Promise.all([
        changeAdminAccess(database, operator.id, true),
        changeAdminAccess(database, operator.id, true),
      ])
      assert.equal(grants.filter(Boolean).length, 1)
      const me = await read(operator, '/v1/auth/me').expect(200)
      assert.equal(me.body.user.admin, true)
      await read(operator, `${health}?ownerId=${member.id}`).expect(400)
    },
  )

  await t.test(
    'reports bounded operational metadata without private content or live provider calls',
    async () => {
      const version = await database.documentVersion.create({
        data: {
          document: {
            create: {
              ownerId: member.id,
              title: 'Private document title',
              state: 'READY',
            },
          },
          number: 1,
          mediaType: 'text/plain',
          sizeBytes: 5,
          sha256: 'a'.repeat(64),
        },
      })
      const job = await database.analysisJob.create({
        data: {
          ownerId: member.id,
          versionId: version.id,
          sourceIds: [],
          settings: { private: 'private input' },
        },
      })
      const jobPath = `/v1/analysis-jobs/${job.id}`
      await read(member, jobPath).expect(200)
      await read(operator, jobPath).expect(404)
      await read(operator, `${jobPath}/report`).expect(404)
      await writeWorkerHeartbeat(database, true, true)
      const observe = providerObserver(database)
      await observe('crossref', 'limited')
      await observe('openalex', 'complete')
      await observe('crossref', 'consent-required')
      const europePmc = await database.providerObservation.findUnique({
        where: { provider: 'europe-pmc' },
      })
      const checked = await read()
        .expect(200)
        .expect('Cache-Control', 'no-store')
      assert.deepEqual(checked.body.services, {
        api: 'ready',
        postgresql: 'ready',
        storage: 'ready',
        analyzer: 'unavailable',
        redis: 'ready',
      })
      assert.equal(checked.body.worker.status, 'online')
      assert.equal(checked.body.worker.dispatch, 'ready')
      assert.ok(checked.body.backlog.queued >= 1)
      assert.ok(checked.body.backlog.readyToDispatch >= 1)
      assert.ok(checked.body.backlog.oldestQueuedAt)
      assert.ok(checked.body.accounts.active >= 2)
      assert.ok(checked.body.accounts.administrators >= 1)
      assert.ok(checked.body.accounts.pendingDeletion >= 1)
      assert.equal(checked.body.audit[0].action, 'GRANTED')
      assert.equal(
        checked.body.providers.find(({ provider }) => provider === 'crossref')
          .status,
        'limited',
      )
      assert.deepEqual(
        checked.body.providers.find(({ provider }) => provider === 'openalex'),
        {
          provider: 'openalex',
          enabled: false,
          status: null,
          observedAt: null,
        },
      )
      assert.deepEqual(
        checked.body.providers.find(
          ({ provider }) => provider === 'europe-pmc',
        ),
        {
          provider: 'europe-pmc',
          enabled: true,
          status: europePmc?.status ?? null,
          observedAt: europePmc?.observedAt.toISOString() ?? null,
        },
      )
      for (const privateValue of [
        version.id,
        job.id,
        member.id,
        operator.id,
        'Private document title',
        'private input',
        'private-password-hash',
        'example.test',
        'Internal analyzer diagnostics',
      ]) {
        assert.ok(!checked.text.includes(privateValue))
      }
      // The database clock can trail the application clock that schedules jobs.
      await database.analysisJob.update({
        where: { id: job.id },
        data: { availableAt: new Date(Date.now() + 5000) },
      })
      const waiting = (await read().expect(200)).body.backlog.readyToDispatch
      t.mock.timers.enable({ apis: ['Date'], now: Date.now() + 10_000 })
      try {
        assert.equal(
          (await read().expect(200)).body.backlog.readyToDispatch,
          waiting + 1,
        )
      } finally {
        t.mock.timers.reset()
      }
      await writeWorkerHeartbeat(database, false, false)
      assert.equal(
        (await read().expect(200)).body.services.redis,
        'unavailable',
      )
      await database.workerHeartbeat.update({
        where: { service: 'analysis' },
        data: { observedAt: new Date(0) },
      })
      const stale = (await read().expect(200)).body
      assert.equal(stale.worker.status, 'stale')
      assert.equal(stale.services.redis, 'unknown')
    },
  )

  await t.test(
    'rechecks access after probes and records revocation atomically',
    async () => {
      const entered = Promise.withResolvers()
      const release = Promise.withResolvers()
      storageProbe = async () => {
        entered.resolve()
        await release.promise
        return true
      }
      const inFlight = read().then((result) => result)
      await entered.promise
      try {
        assert.equal(
          await changeAdminAccess(database, operator.id, false),
          true,
        )
      } finally {
        release.resolve()
      }
      const denied = await inFlight
      assert.equal(denied.status, 403)
      assert.equal(denied.body.error.code, 'ADMIN_REQUIRED')
      await read().expect(403)
      const me = await read(operator, '/v1/auth/me').expect(200)
      assert.equal(me.body.user.admin, undefined)
      assert.deepEqual(
        (
          await database.adminRoleEvent.findMany({
            where: { subjectId: operator.id },
            orderBy: { id: 'asc' },
            select: { action: true },
          })
        ).map(({ action }) => action),
        ['GRANTED', 'REVOKED'],
      )
    },
  )
}
