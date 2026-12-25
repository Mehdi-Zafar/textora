import { Router } from 'express'
import { requireSession, sessionCookieName, sessionUser } from './auth.js'
import type { loadConfig } from './config.js'
import { databaseReady } from './database.js'
import { enabledSearchProviders } from './discovery-runtime.js'
import { sendError } from './errors.js'
import { Prisma, type PrismaClient } from './generated/prisma/client.js'
import { activeJobStates } from './local-analysis.js'
import { maintenanceStatus } from './maintenance.js'
import {
  analysisWorkerService,
  observedOutcome,
  providerIds,
} from './operational-health.js'

const auditLimit = 20
const heartbeatLifetime = 30_000
const runningStates = Prisma.join(
  activeJobStates.filter((state) => state !== 'QUEUED'),
)
const adminRequired = {
  code: 'ADMIN_REQUIRED',
  message: 'Administrator access is required.',
}

type Probes = {
  analyzer?: () => Promise<boolean>
  storage?: () => Promise<boolean>
}
type Counts = {
  queued: number
  readyToDispatch: number
  running: number
  expiredLeases: number
  complete: number
  partial: number
  failed: number
  canceled: number
  oldestQueuedAt: Date | null
  activeAccounts: number
  administrators: number
  pendingDeletion: number
  documents: number
  sources: number
  documentBytes: number
}

export function analyzerReadiness(origin: string) {
  return async () => {
    const response = await fetch(new URL('/health/ready', origin), {
      method: 'HEAD',
      signal: AbortSignal.timeout(3000),
      redirect: 'error',
    })
    return response.status === 200
  }
}

async function probe(check?: () => Promise<boolean>) {
  if (!check) return 'not-configured' as const
  return (await Promise.resolve()
    .then(check)
    .catch(() => false))
    ? ('ready' as const)
    : ('unavailable' as const)
}

async function readCounts(database: PrismaClient) {
  // Job times are written and dispatched using the application clock.
  const now = new Date()
  const [counts] = await database.$queryRaw<Counts[]>`
    SELECT * FROM (
      SELECT
        count(*) FILTER (WHERE state = 'QUEUED')::int AS queued,
        count(*) FILTER (WHERE state = 'QUEUED' AND "availableAt" <= ${now})::int AS "readyToDispatch",
        count(*) FILTER (WHERE state::text IN (${runningStates}))::int AS running,
        count(*) FILTER (WHERE state::text IN (${runningStates}) AND "leaseUntil" <= ${now})::int AS "expiredLeases",
        count(*) FILTER (WHERE state = 'COMPLETE')::int AS complete,
        count(*) FILTER (WHERE state = 'PARTIAL')::int AS partial,
        count(*) FILTER (WHERE state = 'FAILED')::int AS failed,
        count(*) FILTER (WHERE state = 'CANCELED')::int AS canceled,
        min("createdAt") FILTER (WHERE state = 'QUEUED') AS "oldestQueuedAt"
      FROM "AnalysisJob"
    ) jobs CROSS JOIN (
      SELECT
        count(*) FILTER (WHERE "deletionStartedAt" IS NULL)::int AS "activeAccounts",
        count(*) FILTER (WHERE "deletionStartedAt" IS NULL AND "isAdmin")::int AS administrators,
        count(*) FILTER (WHERE "deletionStartedAt" IS NOT NULL)::int AS "pendingDeletion"
      FROM "User"
    ) accounts CROSS JOIN (
      SELECT
        (SELECT count(*)::int FROM "Document") AS documents,
        (SELECT count(*)::int FROM "SourceDocument") AS sources,
        (SELECT coalesce(sum("sizeBytes"), 0)::float8 FROM "DocumentVersion") AS "documentBytes"
    ) stored
  `
  if (!counts) throw new Error('Operational counts are unavailable.')
  const {
    activeAccounts,
    administrators,
    pendingDeletion,
    documents,
    sources,
    documentBytes,
    ...backlog
  } = counts
  return {
    stored: { documents, sources, documentBytes },
    accounts: { active: activeAccounts, administrators, pendingDeletion },
    backlog,
  }
}

export function adminRoutes(
  database: PrismaClient | undefined,
  origin: string,
  discovery: ReturnType<typeof loadConfig>['discovery'],
  probes: Probes,
) {
  const router = Router({ caseSensitive: true, strict: true })
  if (!database) {
    router.get('/health', (_request, response) => sendError(response, 503))
    return router
  }
  const cookie = sessionCookieName(origin)
  const activeProviders = new Set<string>(enabledSearchProviders(discovery))
  if (discovery.enabled && discovery.crossref.enabled)
    activeProviders.add('crossref')
  router.get(
    '/health',
    requireSession(database, cookie),
    async (request, response) => {
      if (!response.locals.user.admin)
        return sendError(response, 403, adminRequired)
      if (Object.keys(request.query).length) return sendError(response, 400)

      const [
        postgresql,
        storage,
        analyzer,
        heartbeat,
        counts,
        maintenance,
        observed,
        audit,
      ] = await Promise.all([
        probe(() => databaseReady(database)),
        probe(probes.storage),
        probe(probes.analyzer),
        database.workerHeartbeat.findUnique({
          where: { service: analysisWorkerService },
          select: { observedAt: true, redisReady: true, dispatched: true },
        }),
        readCounts(database),
        maintenanceStatus(database),
        database.providerObservation.findMany({
          where: { provider: { in: [...activeProviders] } },
          select: { provider: true, status: true, observedAt: true },
        }),
        database.adminRoleEvent.findMany({
          orderBy: [{ createdAt: 'desc' }, { id: 'desc' }],
          take: auditLimit,
          select: { action: true, createdAt: true },
        }),
      ])
      const user = await sessionUser(database, request, cookie)
      if (!user) return sendError(response, 401)
      if (!user.admin) return sendError(response, 403, adminRequired)

      const now = new Date()
      const fresh =
        heartbeat !== null &&
        now.getTime() - heartbeat.observedAt.getTime() <= heartbeatLifetime
      const observations = new Map(observed.map((row) => [row.provider, row]))
      return response.json({
        observedAt: now,
        services: {
          api: 'ready',
          postgresql,
          storage,
          analyzer,
          redis: fresh
            ? heartbeat.redisReady
              ? 'ready'
              : 'unavailable'
            : 'unknown',
        },
        worker: {
          status: fresh ? 'online' : heartbeat ? 'stale' : 'unobserved',
          observedAt: heartbeat?.observedAt ?? null,
          dispatch: fresh
            ? heartbeat.dispatched
              ? 'ready'
              : 'unavailable'
            : 'unknown',
        },
        ...counts,
        maintenance,
        providers: providerIds.map((provider) => {
          const observation = observations.get(provider)
          return {
            provider,
            enabled: activeProviders.has(provider),
            status:
              (observation && observedOutcome(observation.status)) ?? null,
            observedAt: observation?.observedAt ?? null,
          }
        }),
        audit,
      })
    },
  )
  return router
}
