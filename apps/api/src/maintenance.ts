import { DocumentStore } from './documents.js'
import type { PrismaClient } from './generated/prisma/client.js'
import { activeJobStates } from './local-analysis.js'
import type { BlobInventory, BlobStorage } from './storage.js'

const hour = 3_600_000
// Longer than any upload can hold a reservation, so work in progress is never collected.
const staleAge = hour
const itemsPerRun = 500
const jobsPerDelete = 25
const runsKept = 50

export type MaintenanceOptions = {
  retentionDays?: number | undefined
  dryRun?: boolean
  // Must equal the reported count, so a changed or mistaken view removes nothing.
  removeUnknownFiles?: number | undefined
}
type Tally = (count: number) => void

async function unknownFiles(
  database: PrismaClient,
  storage: BlobInventory,
  before: Date,
) {
  const unknown: { id: string; sizeBytes: number }[] = []
  let page: typeof unknown = []
  // List files before reading records. A record is always committed before its file.
  async function check() {
    const where = { id: { in: page.map(({ id }) => id) } }
    const select = { id: true } as const
    const rows = await Promise.all([
      database.documentVersion.findMany({ where, select }),
      database.documentVersionUpload.findMany({ where, select }),
    ])
    const known = new Set(rows.flat().map(({ id }) => id))
    unknown.push(...page.filter(({ id }) => !known.has(id)))
    page = []
  }
  for await (const { id, sizeBytes, modifiedAt } of storage.list()) {
    if (modifiedAt >= before) continue
    page.push({ id, sizeBytes })
    if (page.length === itemsPerRun) await check()
  }
  if (page.length) await check()
  return unknown
}

export async function runMaintenance(
  database: PrismaClient,
  storage: (BlobStorage & BlobInventory) | undefined,
  { retentionDays, dryRun = false, removeUnknownFiles }: MaintenanceOptions,
) {
  const startedAt = new Date()
  const stale = new Date(startedAt.getTime() - staleAge)
  const removed: Record<string, number> = {}
  const failed: string[] = []
  const documents = storage && new DocumentStore(database, storage)

  async function task(
    name: string,
    count: () => Promise<number>,
    remove: (tally: Tally) => Promise<void>,
  ) {
    removed[name] = 0
    try {
      if (dryRun) removed[name] = await count()
      else
        await remove((amount) => {
          removed[name]! += amount
        })
    } catch {
      failed.push(name)
    }
  }
  async function each<T>(
    items: T[],
    remove: (item: T, store: DocumentStore) => Promise<unknown>,
    tally: Tally,
  ) {
    if (!documents) {
      if (items.length) throw new Error('Private storage is not configured.')
      return
    }
    // One unreadable file must not keep the remaining items from being removed.
    let interrupted = false
    for (const item of items) {
      try {
        await remove(item, documents)
        tally(1)
      } catch {
        interrupted = true
      }
    }
    if (interrupted) throw new Error('Some items could not be removed.')
  }

  const page = { orderBy: { id: 'asc' }, take: itemsPerRun } as const
  const accounts = { deletionStartedAt: { lte: stale } }
  await task(
    'interruptedAccountDeletions',
    () => database.user.count({ where: accounts }),
    async (tally) =>
      each(
        await database.user.findMany({
          where: accounts,
          select: { id: true },
          ...page,
        }),
        async ({ id }, store) => {
          await store.purgeAccount(id)
          await database.user.deleteMany({
            where: { id, deletionStartedAt: { not: null } },
          })
        },
        tally,
      ),
  )
  for (const [name, state, where] of [
    ['interruptedDeletions', 'DELETING', {}],
    ['interruptedUploads', 'STAGING', { createdAt: { lte: stale } }],
  ] as const) {
    const pending = { state, ...where }
    await task(
      name,
      () => database.document.count({ where: pending }),
      async (tally) =>
        each(
          await database.document.findMany({
            where: pending,
            select: { id: true, ownerId: true },
            ...page,
          }),
          ({ id, ownerId }, store) => store.purge(ownerId, id, [state]),
          tally,
        ),
    )
  }
  const reservations = { createdAt: { lte: stale } }
  await task(
    'interruptedVersionUploads',
    () => database.documentVersionUpload.count({ where: reservations }),
    async (tally) =>
      each(
        await database.documentVersionUpload.findMany({
          where: reservations,
          select: {
            id: true,
            documentId: true,
            document: { select: { ownerId: true } },
          },
          ...page,
        }),
        ({ id, documentId, document }, store) =>
          store.discardUpload(document.ownerId, documentId, id),
        tally,
      ),
  )

  const expired = { where: { expiresAt: { lte: startedAt } } }
  await task(
    'expiredSessions',
    () => database.session.count(expired),
    async (tally) => tally((await database.session.deleteMany(expired)).count),
  )
  await task(
    'expiredReportLinks',
    () => database.reportShare.count(expired),
    async (tally) =>
      tally((await database.reportShare.deleteMany(expired)).count),
  )
  await task(
    'expiredCachedSources',
    () => database.externalSourceCache.count(expired),
    async (tally) =>
      tally((await database.externalSourceCache.deleteMany(expired)).count),
  )

  if (retentionDays !== undefined) {
    const cutoff = new Date(startedAt.getTime() - retentionDays * 24 * hour)
    // A finished job is last updated when it reaches its outcome.
    const finished = {
      state: { notIn: [...activeJobStates] },
      updatedAt: { lt: cutoff },
    }
    await task(
      'retainedAnalyses',
      () => database.analysisJob.count({ where: finished }),
      async (tally) => {
        for (;;) {
          const jobs = await database.analysisJob.findMany({
            where: finished,
            select: { id: true },
            orderBy: { id: 'asc' },
            take: jobsPerDelete,
          })
          if (!jobs.length) break
          const { count } = await database.analysisJob.deleteMany({
            // Check again because a retry can return a finished job to the queue.
            where: { ...finished, id: { in: jobs.map(({ id }) => id) } },
          })
          tally(count)
        }
        await database.$executeRaw`
          DELETE FROM "AnalysisBatch" batch
          WHERE batch."createdAt" < ${cutoff} AND NOT EXISTS (
            SELECT 1 FROM "AnalysisJob" job
            WHERE job."ownerId" = batch."ownerId" AND batch.outcomes @>
              jsonb_build_array(jsonb_build_object('jobId', job.id::text))
          )
        `
      },
    )
  }

  const files = { unknown: 0, unknownBytes: 0, removed: 0 }
  if (storage)
    try {
      const unknown = await unknownFiles(database, storage, stale)
      files.unknown = unknown.length
      files.unknownBytes = unknown.reduce(
        (total, { sizeBytes }) => total + sizeBytes,
        0,
      )
      if (!dryRun && removeUnknownFiles !== undefined) {
        if (removeUnknownFiles !== unknown.length)
          throw new Error('The unknown file count changed.')
        for (const { id } of unknown) {
          await storage.remove(id)
          files.removed++
        }
      }
    } catch {
      failed.push('unknownFiles')
    }

  const result = { removed, failed, files }
  const complete = !failed.length
  if (!dryRun) {
    const { id } = await database.maintenanceRun.create({
      data: { startedAt, finishedAt: new Date(), complete, result },
      select: { id: true },
    })
    await database.maintenanceRun.deleteMany({
      where: { id: { lte: id - runsKept } },
    })
  }
  return { complete, dryRun, ...result }
}

export async function maintenanceStatus(database: PrismaClient) {
  const newest = {
    orderBy: { id: 'desc' },
    select: { finishedAt: true, complete: true, result: true },
  } as const
  const [last, lastComplete] = await Promise.all([
    database.maintenanceRun.findFirst(newest),
    database.maintenanceRun.findFirst({ ...newest, where: { complete: true } }),
  ])
  const result = last?.result as
    Awaited<ReturnType<typeof runMaintenance>> | undefined
  return {
    lastRunAt: last?.finishedAt ?? null,
    complete: last?.complete ?? null,
    lastCompleteAt: lastComplete?.finishedAt ?? null,
    unknownFiles: result?.files.unknown ?? null,
  }
}
