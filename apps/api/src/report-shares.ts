import { randomBytes } from 'node:crypto'
import express, { Router } from 'express'
import { rateLimit } from 'express-rate-limit'
import { z } from 'zod'
import { requireOrigin } from './auth.js'
import { sendError } from './errors.js'
import type { PrismaClient } from './generated/prisma/client.js'
import { sha256 } from './hash.js'
import { ownedAnalysis, type SavedReport } from './local-analysis.js'
import { validSourceExclusions } from './report-view.js'
import { calculateSimilarity, scoreFilters } from './similarity-score.js'

const grantInput = z.strictObject({
  hours: z.union([z.literal(1), z.literal(24), z.literal(168)]),
  acknowledge: z.literal(true),
  filters: scoreFilters.optional(),
})
const tokenInput = z.strictObject({
  token: z.string().regex(/^[A-Za-z0-9_-]{43}$/u),
})
const grantParams = z.object({ shareId: z.uuidv4() })
const publicGrant = { id: true, createdAt: true, expiresAt: true } as const
const json = express.json({ limit: '8kb', inflate: false })

type ShareableReport = {
  saved: SavedReport
  state: string
  report: { createdAt: Date }
}

export function reportShareManagement(
  database: PrismaClient,
  origin: string,
  readReport: (
    jobId: string,
    ownerId: string,
  ) => Promise<ShareableReport | 404 | 409>,
) {
  const router = Router({
    mergeParams: true,
    strict: true,
    caseSensitive: true,
  })
  const sameOrigin = requireOrigin(origin)
  router.use(async (request, response, next) => {
    const job = z.uuidv4().safeParse(request.params.jobId)
    if (!job.success) return sendError(response, 404)
    const report = await readReport(job.data, response.locals.user.id)
    if (typeof report === 'number') return sendError(response, report)
    response.locals.jobId = job.data
    response.locals.report = report
    next()
  })

  router.get('/', async (_request, response) => {
    const shares = await database.reportShare.findMany({
      where: { jobId: response.locals.jobId, expiresAt: { gt: new Date() } },
      select: publicGrant,
      orderBy: [{ createdAt: 'desc' }, { id: 'desc' }],
    })
    return response.json({ shares })
  })

  router.post('/', sameOrigin, json, async (request, response) => {
    if (!request.is('application/json')) return sendError(response, 415)
    const input = grantInput.safeParse(request.body)
    if (!input.success) return sendError(response, 400)
    const jobId: string = response.locals.jobId
    const { saved, state, report }: ShareableReport = response.locals.report
    if (state !== 'COMPLETE' && state !== 'PARTIAL')
      return sendError(response, 409)
    const filters = input.data.filters ?? saved.settings
    if (!validSourceExclusions(saved, filters)) return sendError(response, 400)
    const token = randomBytes(32).toString('base64url')
    const {
      excludedSourceIds,
      matchTypes,
      minimumMatchWords,
      excludeQuotations,
      excludeBibliography,
    } = filters
    const { requestedSources, comparedSources, completeSources } =
      saved.coverage
    const summary = {
      createdAt: report.createdAt.toISOString(),
      status: state,
      score: calculateSimilarity(saved.scoreText, saved.sources, filters),
      coverage: { requestedSources, comparedSources, completeSources },
      filters: {
        matchTypes,
        minimumMatchWords,
        excludeQuotations,
        excludeBibliography,
        excludedSources: new Set(excludedSourceIds).size,
      },
    }
    const share = await database.$transaction(async (tx) => {
      const rows = await tx.$queryRaw<{ jobId: string }[]>`
        SELECT "jobId" FROM "SimilarityReport" WHERE "jobId" = ${jobId}::uuid FOR UPDATE
      `
      if (!rows.length) return 404 as const
      const now = new Date()
      await tx.reportShare.deleteMany({
        where: { jobId, expiresAt: { lte: now } },
      })
      if ((await tx.reportShare.count({ where: { jobId } })) >= 10)
        return 429 as const
      return tx.reportShare.create({
        data: {
          jobId,
          summary,
          tokenHash: sha256(token),
          expiresAt: new Date(now.getTime() + input.data.hours * 3_600_000),
        },
        select: publicGrant,
      })
    })
    if (typeof share === 'number') return sendError(response, share)
    return response.status(201).json({ share, token })
  })

  router.delete('/:shareId', sameOrigin, async (request, response) => {
    const params = grantParams.safeParse(request.params)
    if (!params.success) return sendError(response, 404)
    const revoked = await database.reportShare.deleteMany({
      where: { id: params.data.shareId, jobId: response.locals.jobId },
    })
    if (!revoked.count) return sendError(response, 404)
    return response.status(204).end()
  })
  return router
}

export function reportShareAccess(
  database: PrismaClient | undefined,
  origin: string,
) {
  const router = Router({ strict: true, caseSensitive: true })
  const limit = rateLimit({
    windowMs: 60_000,
    limit: 60,
    standardHeaders: 'draft-8',
    legacyHeaders: false,
    validate: { xForwardedForHeader: false, forwardedHeader: false },
    handler: (_request, response) => sendError(response, 429),
  })
  router.post(
    '/open',
    requireOrigin(origin),
    limit,
    json,
    async (request, response) => {
      response.set({
        'Referrer-Policy': 'no-referrer',
        'X-Content-Type-Options': 'nosniff',
      })
      if (!database) return sendError(response, 503)
      if (!request.is('application/json')) return sendError(response, 415)
      const input = tokenInput.safeParse(request.body)
      if (!input.success) return sendError(response, 404)
      const tokenHash = sha256(input.data.token)
      const grant = await database.reportShare.findUnique({
        where: { tokenHash, expiresAt: { gt: new Date() } },
        select: {
          jobId: true,
          report: {
            select: { job: { select: { ownerId: true, sourceIds: true } } },
          },
        },
      })
      if (!grant) return sendError(response, 404)
      const { ownerId, sourceIds } = grant.report.job
      const sources = await database.sourceDocument.count({
        where: { id: { in: sourceIds }, ownerId },
      })
      if (sources !== sourceIds.length) return sendError(response, 404)
      const active = await database.reportShare.findUnique({
        where: {
          tokenHash,
          expiresAt: { gt: new Date() },
          report: {
            job: {
              ...ownedAnalysis(ownerId),
              state: { in: ['COMPLETE', 'PARTIAL'] },
            },
          },
        },
        select: { summary: true, expiresAt: true },
      })
      if (!active) return sendError(response, 404)
      return response.json(active)
    },
  )
  return router
}
