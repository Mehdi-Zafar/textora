import express, { Router } from 'express'
import { z } from 'zod'
import { admit, queueJob, requestJob } from './analysis-admission.js'
import { requireOrigin } from './auth.js'
import { sendError } from './errors.js'
import type { PrismaClient } from './generated/prisma/client.js'
import { sha256 } from './hash.js'
import { ownedAnalysis } from './local-analysis.js'
import { comparisonSourceId, scoreFilters } from './similarity-score.js'

const id = z.uuidv4().transform((value) => value.toLowerCase())
const selection = z.strictObject({ documentId: id, versionId: id })
const createBatch = z
  .strictObject({
    batchId: id,
    documents: z.array(selection).min(1).max(5),
    sourceIds: z.array(comparisonSourceId).max(20).default([]),
    referenceVersionIds: z.array(comparisonSourceId).max(20).default([]),
    filters: scoreFilters.prefault({}),
  })
  .refine(({ sourceIds, referenceVersionIds, filters }) => {
    const ids = new Set([...sourceIds, ...referenceVersionIds])
    return (
      ids.size >= 1 &&
      ids.size <= 20 &&
      ids.size === sourceIds.length + referenceVersionIds.length &&
      filters.excludedSourceIds.every((id) => ids.has(id))
    )
  })
const outcome = z.union([
  z.object({ jobId: id }),
  z.object({ reason: z.literal([404, 409, 422, 429]) }),
])
const outcomes = z.array(outcome).min(1).max(5)
type Outcome = z.output<typeof outcome>

export function analysisBatches(
  database: PrismaClient,
  origin: string,
  enabled: boolean,
  activeJobs: number,
) {
  const router = Router({ caseSensitive: true, strict: true })
  router.post(
    '/',
    requireOrigin(origin),
    express.json({ limit: '8kb', inflate: false }),
    async (request, response) => {
      if (!request.is('application/json')) return sendError(response, 415)
      const input = createBatch.safeParse(request.body)
      if (!input.success) return sendError(response, 400)
      const ownerId: string = response.locals.user.id
      const { batchId, documents, ...shared } = input.data
      const fingerprint = sha256(JSON.stringify({ documents, ...shared }))
      const where = { ownerId_id: { ownerId, id: batchId } }
      const result = await admit(
        database,
        ownerId,
        activeJobs,
        async (tx, slots) => {
          const previous = await tx.analysisBatch.findUnique({
            where,
            select: { fingerprint: true },
          })
          if (previous)
            return previous.fingerprint === fingerprint
              ? (202 as const)
              : (409 as const)
          if (!enabled) return 503 as const

          // Claim the request key and publish the jobs and ordered outcomes atomically.
          const claimed = await tx.analysisBatch.createMany({
            data: { ownerId, id: batchId, outcomes: [], fingerprint },
            skipDuplicates: true,
          })
          if (!claimed.count) return 503 as const

          const seen = new Set<string>()
          const items: Outcome[] = []
          for (const document of documents) {
            if (seen.has(document.documentId)) {
              items.push({ reason: 409 })
              continue
            }
            seen.add(document.documentId)
            const parsed = requestJob.safeParse({ ...document, ...shared })
            if (!parsed.success) items.push({ reason: 422 })
            else if (!slots) items.push({ reason: 429 })
            else {
              const job = await queueJob(tx, ownerId, parsed.data)
              if (typeof job === 'number') items.push({ reason: job })
              else {
                slots--
                items.push({ jobId: job.id })
              }
            }
          }
          await tx.analysisBatch.update({ where, data: { outcomes: items } })
          return 202 as const
        },
      )
      if (result === 409)
        return sendError(response, 409, {
          code: 'BATCH_KEY_CONFLICT',
          message: 'This batch key already belongs to a different request.',
        })
      if (result !== 202) return sendError(response, result)
      response
        .location(`/v1/analysis-jobs/batches/${batchId}`)
        .status(202)
        .json({ batchId })
    },
  )
  router.get('/', async (_request, response) => {
    const batches = await database.analysisBatch.findMany({
      where: { ownerId: response.locals.user.id },
      select: { id: true, createdAt: true, outcomes: true },
      take: 10,
      orderBy: [{ createdAt: 'desc' }, { id: 'desc' }],
    })
    response.json({
      batches: batches.map((row) => ({
        batchId: row.id,
        createdAt: row.createdAt,
        itemCount: outcomes.parse(row.outcomes).length,
      })),
    })
  })
  router.get('/:batchId', async (request, response) => {
    const batchId = id.safeParse(request.params.batchId)
    if (!batchId.success) return sendError(response, 404)
    const ownerId: string = response.locals.user.id
    const batch = await database.analysisBatch.findUnique({
      where: { ownerId_id: { ownerId, id: batchId.data } },
      select: { createdAt: true, outcomes: true },
    })
    if (!batch) return sendError(response, 404)
    const items = outcomes.parse(batch.outcomes)
    const jobs = await database.analysisJob.findMany({
      where: {
        ...ownedAnalysis(ownerId),
        id: {
          in: items.flatMap((item) => ('jobId' in item ? [item.jobId] : [])),
        },
      },
      select: {
        id: true,
        state: true,
        version: { select: { document: { select: { title: true } } } },
      },
    })
    const byId = new Map(jobs.map((job) => [job.id, job]))
    response.json({
      batchId: batchId.data,
      createdAt: batch.createdAt,
      items: items.map((item, index) => {
        if ('reason' in item)
          return { index, status: 'rejected', reason: item.reason }
        const job = byId.get(item.jobId)
        if (!job) return { index, status: 'unavailable' }
        return {
          index,
          status: 'job',
          jobId: job.id,
          state: job.state.toLowerCase(),
          title: job.version.document.title,
        }
      }),
    })
  })
  return router
}
