import assert from 'node:assert/strict'
import { createHash, randomBytes, randomUUID } from 'node:crypto'
import { Router } from 'express'
import request from 'supertest'
import { createApp } from '../dist/app.js'
import { sessionCookieName } from '../dist/auth.js'
import { dashboardRoutes } from '../dist/dashboard-routes.js'
import { connectDatabase } from '../dist/database.js'
import { createLogger } from '../dist/logger.js'

const origin = 'http://127.0.0.1:5173'
const endpoint = '/v1/dashboard'
const sha256 = 'a'.repeat(64)
const at = (seconds) => new Date(Date.UTC(2026, 11, 20, 12, 0, seconds))
const empty = { documents: 0, analyses: 0, activeAnalyses: 0, reports: 0 }

function dashboard(database) {
  const routes = Router().use(endpoint, dashboardRoutes(database, origin))
  return request(createApp(createLogger('silent'), routes))
}

async function account(database, name) {
  const token = randomBytes(32).toString('base64url')
  const user = await database.user.create({
    data: {
      email: `dashboard-${name}@example.test`,
      passwordHash: 'session-only fixture',
      sessions: {
        create: {
          tokenHash: createHash('sha256').update(token).digest('hex'),
          expiresAt: new Date(Date.now() + 60_000),
        },
      },
    },
  })
  return { id: user.id, cookie: `${sessionCookieName(origin)}=${token}` }
}

function document(
  database,
  ownerId,
  title,
  state,
  createdAt,
  withVersion = true,
) {
  const versions = withVersion
    ? { create: { number: 1, mediaType: 'text/plain', sizeBytes: 1, sha256 } }
    : undefined
  return database.document.create({
    data: { ownerId, title, state, createdAt, versions },
    include: { versions: true },
  })
}

const payload = {
  initialScore: {
    profile: 'lexical-score-v1',
    status: 'available',
    percentage: 0,
  },
  coverage: { comparedSources: 1, requestedSources: 1 },
  matches: ['private-passage-sentinel'],
}

export async function verifyDashboard(t, databaseUrl) {
  const database = connectDatabase(databaseUrl)
  t.after(() => database.$disconnect())
  const api = dashboard(database)
  const [owner, visitor] = await Promise.all([
    account(database, 'owner'),
    account(database, 'visitor'),
  ])
  const get = (session) => api.get(endpoint).set('Cookie', session.cookie)

  await t.test(
    'requires a session and returns an uncached empty workspace',
    async () => {
      await dashboard(undefined).get(endpoint).expect(503)
      await api.get(endpoint).expect(401)
      await get(owner).query({ ownerId: visitor.id }).expect(400)
      const response = await get(owner)
        .expect('Cache-Control', 'no-store')
        .expect(200)
      assert.deepEqual(response.body, {
        ownerId: owner.id,
        counts: empty,
        reports: [],
        activity: [],
      })
    },
  )

  const [paper, reference, removing, foreign] = await Promise.all([
    document(database, owner.id, 'Owner paper', 'READY', at(1)),
    document(database, owner.id, 'Owner reference', 'READY', at(2)),
    document(database, owner.id, 'Removing reference', 'DELETING', at(59)),
    document(database, visitor.id, 'Visitor paper', 'READY', at(59)),
    document(database, owner.id, 'Unpublished upload', 'STAGING', at(59)),
    document(database, owner.id, 'Missing version', 'READY', at(59), false),
  ])

  const sources = await Promise.all(
    [owner, visitor].map((user) =>
      database.sourceDocument.create({
        data: {
          ownerId: user.id,
          text: 'Private source body',
          textSha256: sha256,
          extractionProfile: 'fixture',
          segmentationProfile: 'fixture',
        },
      }),
    ),
  )
  const job = ({
    ownerId = owner.id,
    versionId = paper.versions[0].id,
    referenceId,
    sourceIds = [],
    state = 'QUEUED',
    createdAt = at(3),
    report,
  } = {}) =>
    database.analysisJob.create({
      data: {
        ownerId,
        versionId,
        sourceIds,
        state,
        createdAt,
        settings: {},
        references: referenceId
          ? { create: { versionId: referenceId } }
          : undefined,
        report: report ? { create: report } : undefined,
      },
    })
  const right = await job({
    referenceId: reference.versions[0].id,
    sourceIds: [sources[0].id],
    state: 'COMPLETE',
    report: { payload, createdAt: at(20) },
  })
  const partial = await job({
    state: 'PARTIAL',
    report: { payload: {}, createdAt: at(21) },
  })
  const active = await job({ state: 'COMPARING', createdAt: at(19) })
  const [foreignSourceJob, missingSourceJob] = await Promise.all([
    job({
      sourceIds: [sources[1].id],
      state: 'COMPLETE',
      report: { payload, createdAt: at(59) },
    }),
    job({
      sourceIds: [randomUUID()],
      state: 'COMPLETE',
      report: { payload, createdAt: at(59) },
    }),
    job({ versionId: foreign.versions[0].id, createdAt: at(59) }),
    job({ referenceId: foreign.versions[0].id, createdAt: at(59) }),
    job({ referenceId: removing.versions[0].id, createdAt: at(59) }),
    job({
      ownerId: visitor.id,
      versionId: paper.versions[0].id,
      createdAt: at(59),
    }),
  ])

  await t.test(
    'scopes counts, report metadata and lifecycle events to accessible rows',
    async () => {
      const response = await get(owner).expect(200)
      assert.equal(response.body.ownerId, owner.id)
      assert.deepEqual(response.body.counts, {
        documents: 2,
        analyses: 5,
        activeAnalyses: 1,
        reports: 2,
      })
      assert.deepEqual(response.body.reports, [
        {
          jobId: partial.id,
          title: paper.title,
          versionNumber: 1,
          status: 'partial',
          createdAt: at(21).toISOString(),
          similarityPercentage: null,
          coverage: null,
        },
        {
          jobId: right.id,
          title: paper.title,
          versionNumber: 1,
          status: 'complete',
          createdAt: at(20).toISOString(),
          similarityPercentage: 0,
          coverage: { comparedSources: 1, requestedSources: 1 },
        },
      ])
      assert.equal(response.body.activity.length, 8)
      assert.deepEqual(response.body.activity.slice(0, 3), [
        {
          kind: 'report-saved',
          id: partial.id,
          title: paper.title,
          at: at(21).toISOString(),
        },
        {
          kind: 'report-saved',
          id: right.id,
          title: paper.title,
          at: at(20).toISOString(),
        },
        {
          kind: 'analysis-queued',
          id: active.id,
          title: paper.title,
          at: at(19).toISOString(),
        },
      ])
      assert.deepEqual(
        response.body.activity
          .filter(({ kind }) => kind === 'analysis-queued')
          .map(({ id }) => id)
          .sort(),
        [
          right.id,
          partial.id,
          active.id,
          foreignSourceJob.id,
          missingSourceJob.id,
        ].sort(),
      )
      assert.deepEqual(response.body.activity.at(-1), {
        kind: 'document-added',
        id: reference.id,
        title: reference.title,
        at: at(2).toISOString(),
      })
      assert.doesNotMatch(
        response.text,
        /private-passage-sentinel|Visitor paper|Unpublished upload|Removing reference/u,
      )

      const other = await get(visitor).expect(200)
      assert.deepEqual(other.body, {
        ownerId: visitor.id,
        counts: { ...empty, documents: 1 },
        reports: [],
        activity: [
          {
            kind: 'document-added',
            id: foreign.id,
            title: foreign.title,
            at: at(59).toISOString(),
          },
        ],
      })
    },
  )

  await t.test(
    'limits recent reports and reflects later visibility changes',
    async () => {
      const latest = await Promise.all(
        Array.from({ length: 6 }, (_, index) =>
          job({
            state: 'COMPLETE',
            report: { payload, createdAt: at(25 + index) },
          }),
        ),
      )
      await database.sourceDocument.delete({ where: { id: sources[0].id } })
      const response = await get(owner).expect(200)
      assert.equal(response.body.counts.reports, 7)
      assert.deepEqual(
        response.body.reports.map(({ jobId }) => jobId),
        latest
          .slice(1)
          .reverse()
          .map(({ id }) => id),
      )

      await database.document.update({
        where: { id: paper.id },
        data: { state: 'DELETING' },
      })
      const after = await get(owner).expect(200)
      assert.deepEqual(after.body.counts, { ...empty, documents: 1 })
      assert.deepEqual(after.body.reports, [])
      assert.deepEqual(
        after.body.activity.map(({ id }) => id),
        [reference.id],
      )
    },
  )
}
