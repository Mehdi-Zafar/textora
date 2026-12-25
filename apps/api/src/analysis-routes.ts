import express, { Router, type RequestHandler } from 'express'
import { z } from 'zod'
import {
  aiAssessmentModel,
  aiAssessmentRelease,
  projectAssessment,
  type AiAssessment,
} from './ai-assessment.js'
import {
  requireOrigin,
  requireSession,
  sessionCookieName,
  sessionUser,
} from './auth.js'
import { connectedSettings } from './connected-settings.js'
import type { DiscoveryRuntime } from './discovery-runtime.js'
import { sendError } from './errors.js'
import type { SearchProvider } from './metadata-search.js'
import {
  admit,
  jobInclude,
  jobStatus,
  queueJob,
  requestJob,
} from './analysis-admission.js'
import { analysisBatches } from './analysis-batches.js'
import { Prisma, type PrismaClient } from './generated/prisma/client.js'
import {
  activeJobStates,
  ownedAnalysis,
  retryableJobStates,
  sourceScope,
  type SavedReport,
} from './local-analysis.js'
import {
  calculateSimilarity,
  comparisonSourceId,
  prepareSimilarity,
  scoreFilters,
} from './similarity-score.js'
import { defaultLimits } from './quotas.js'
import { documentText, reportComparison } from './report-comparison.js'
import { citationMarkerLimit, readCitationData } from './citation-data.js'
import { citationLinkProfile, linkCitationPage } from './citation-linking.js'
import {
  localVerification,
  providerVerification,
  referenceClaim,
} from './reference-verification.js'
import { renderReportPdf } from './report-pdf.js'
import { exportMediaTypes, renderReportExport } from './report-export.js'
import { reportShareManagement } from './report-shares.js'
import { reportView, validSourceExclusions } from './report-view.js'
import type { SemanticReview } from './semantic-review.js'
import { readWritingAnalysis } from './writing-analysis.js'

const jobParams = z.object({ jobId: z.uuidv4() })
const matchParams = jobParams.extend({
  sourceId: comparisonSourceId,
  matchIndex: z
    .string()
    .regex(/^(?:0|[1-9][0-9]{0,3})$/)
    .transform(Number)
    .pipe(z.number().max(1127)),
})
const historyParams = z
  .strictObject({
    cursor: z.uuidv4().optional(),
    documentId: z.uuidv4().optional(),
    versionId: z.uuidv4().optional(),
  })
  .refine(({ documentId, versionId }) => !versionId || !!documentId)
const exportRequest = z.strictObject({ filters: scoreFilters.optional() })
const exportParams = jobParams.extend({
  format: z.enum(
    Object.keys(exportMediaTypes) as (keyof typeof exportMediaTypes)[],
  ),
})
const citationCursor = z
  .string()
  .regex(/^(?:0|[1-9][0-9]{0,3})$/u)
  .transform(Number)
  .pipe(z.number().max(citationMarkerLimit))
  .optional()
const citationQuery = z.strictObject({
  citationOffset: citationCursor,
  referenceOffset: citationCursor,
})
const referenceParams = jobParams.extend({
  referenceIndex: citationCursor
    .unwrap()
    .pipe(z.number().max(citationMarkerLimit - 1)),
})
const referenceConsent = z.strictObject({
  provider: z.literal('crossref'),
  doi: z.string().min(1).max(512),
  consent: z.literal(true),
})
const pageSize = 25
function submittedMatches({
  exact,
  nearExact,
}: SavedReport['sources'][number]) {
  return [
    ...(exact?.matches ?? []).map(({ submitted }) => ({
      type: 'exact' as const,
      submitted,
    })),
    ...(nearExact?.matches ?? []).map(({ submitted }) => ({
      type: 'near-exact' as const,
      submitted,
    })),
  ]
}

export function analysisRoutes(
  database: PrismaClient | undefined,
  origin: string,
  enabled: boolean,
  providers: readonly SearchProvider[] = [],
  semantic?: SemanticReview,
  discovery?: DiscoveryRuntime,
  assessment?: AiAssessment,
  activeJobs = defaultLimits.activeJobs,
) {
  const router = Router({ caseSensitive: true, strict: true })
  if (!database) {
    router.post(['/', '/batches'], (_request, response) =>
      sendError(response, 503),
    )
    router.get(
      ['/', '/batches', '/batches/:batchId', '/:jobId/configuration'],
      (_request, response) => sendError(response, 503),
    )
    return router
  }
  const cookieName = sessionCookieName(origin)
  router.use(requireSession(database, cookieName))
  router.use('/batches', analysisBatches(database, origin, enabled, activeJobs))
  const sameOrigin = requireOrigin(origin)
  const json = express.json({ limit: '8kb', inflate: false })
  let reportExports = 0
  const jobScope = (jobId: string, ownerId: string) => ({
    id: jobId,
    ...ownedAnalysis(ownerId),
  })

  router.get('/providers', (_request, response) =>
    response.json({ providers: enabled ? providers : [] }),
  )

  router.post('/', sameOrigin, json, async (request, response) => {
    if (!request.is('application/json')) return sendError(response, 415)
    const input = requestJob.safeParse(request.body)
    if (!input.success) return sendError(response, 400)
    if (!enabled) return sendError(response, 503)
    const ownerId: string = response.locals.user.id
    if (
      input.data.connected?.providers.some(
        (provider) => !providers.includes(provider),
      )
    )
      return sendError(response, 503)
    const result = await admit(
      database,
      ownerId,
      activeJobs,
      async (tx, slots) =>
        slots ? queueJob(tx, ownerId, input.data) : (429 as const),
    )
    if (typeof result === 'number') return sendError(response, result)
    response.set('Location', `/v1/analysis-jobs/${result.id}`)
    return response.status(202).json(jobStatus(result))
  })

  router.get('/', async (request, response) => {
    const params = historyParams.safeParse(request.query)
    if (!params.success) return sendError(response, 400)
    const ownerId: string = response.locals.user.id
    const { documentId, versionId, cursor } = params.data
    if (
      documentId &&
      !(await database.document.findFirst({
        where: {
          id: documentId,
          ownerId,
          state: 'READY',
          ...(versionId && { versions: { some: { id: versionId } } }),
        },
        select: { id: true },
      }))
    )
      return sendError(response, 404)
    const owned = ownedAnalysis(ownerId)
    const scope = {
      ...owned,
      version: { ...owned.version, documentId, id: versionId },
    }
    const anchor = cursor
      ? await database.analysisJob.findFirst({
          where: { ...scope, id: cursor },
          select: { id: true, createdAt: true },
        })
      : null
    if (cursor && !anchor) return sendError(response, 404)
    const jobs = await database.analysisJob.findMany({
      where: {
        ...scope,
        ...(anchor && {
          OR: [
            { createdAt: { lt: anchor.createdAt } },
            { createdAt: anchor.createdAt, id: { lt: anchor.id } },
          ],
        }),
      },
      include: jobInclude,
      orderBy: [{ createdAt: 'desc' }, { id: 'desc' }],
      take: pageSize + 1,
    })
    const page = jobs.slice(0, pageSize)
    return response.json({
      jobs: page.map(jobStatus),
      nextCursor: jobs.length > pageSize ? page.at(-1)!.id : null,
    })
  })

  router.get('/:jobId/configuration', async (request, response) => {
    const params = jobParams.safeParse(request.params)
    if (!params.success) return sendError(response, 404)
    const ownerId: string = response.locals.user.id
    const job = await database.analysisJob.findFirst({
      where: jobScope(params.data.jobId, ownerId),
      select: {
        sourceIds: true,
        settings: true,
        connected: true,
        references: {
          orderBy: { versionId: 'asc' },
          select: {
            versionId: true,
            version: { select: { document: { select: { title: true } } } },
          },
        },
        version: {
          select: {
            id: true,
            number: true,
            document: { select: { id: true, title: true } },
            extraction: { select: { status: true } },
          },
        },
      },
    })
    if (!job) return sendError(response, 404)
    const settings = scoreFilters.safeParse(job.settings)
    if (!settings.success) return sendError(response, 409)
    const sources = await database.sourceDocument.findMany({
      where: { ...sourceScope(ownerId), id: { in: job.sourceIds } },
      select: {
        id: true,
        provenance: {
          orderBy: [{ createdAt: 'asc' }, { id: 'asc' }],
          take: 1,
          select: { title: true },
        },
      },
    })
    const names = new Map(
      sources.map(({ id, provenance }) => [
        id,
        provenance[0]?.title ?? 'Private source',
      ]),
    )
    const references = [
      ...job.references.map(({ versionId, version }) => ({
        id: versionId,
        title: version.document.title,
        kind: 'document',
      })),
      ...job.sourceIds.flatMap((id) => {
        const title = names.get(id)
        return title === undefined ? [] : [{ id, title, kind: 'source' }]
      }),
    ]
    const connected = connectedSettings.safeParse(job.connected).data
    response.json({
      document: {
        ...job.version.document,
        version: {
          id: job.version.id,
          number: job.version.number,
          analysisReady: job.version.extraction?.status === 'ready',
        },
      },
      references,
      unavailableSources: job.sourceIds.length - sources.length,
      settings: {
        ...settings.data,
        excludedSourceIds: settings.data.excludedSourceIds.filter((id) =>
          references.some((item) => item.id === id),
        ),
      },
      connected: connected
        ? { phrase: connected.phrase, providers: connected.providers }
        : null,
    })
  })

  router.get('/:jobId', async (request, response) => {
    const params = jobParams.safeParse(request.params)
    if (!params.success) return sendError(response, 404)
    const job = await database.analysisJob.findFirst({
      where: jobScope(params.data.jobId, response.locals.user.id),
      include: jobInclude,
    })
    if (!job) return sendError(response, 404)
    return response.json(jobStatus(job))
  })

  for (const operation of ['cancel', 'retry'] as const) {
    router.post(
      `/:jobId/${operation}`,
      sameOrigin,
      async (request, response) => {
        const params = jobParams.safeParse(request.params)
        if (!params.success) return sendError(response, 404)
        const ownerId: string = response.locals.user.id
        const where = jobScope(params.data.jobId, ownerId)
        const cancel = operation === 'cancel'
        const update = (tx: Prisma.TransactionClient) =>
          tx.analysisJob.updateMany({
            where: {
              ...where,
              state: {
                in: cancel ? [...activeJobStates] : [...retryableJobStates],
              },
            },
            data: cancel
              ? { state: 'CANCELED', leaseUntil: null, reason: null }
              : {
                  state: 'QUEUED',
                  generation: { increment: 1 },
                  attempt: 0,
                  processedSources: 0,
                  reason: null,
                  leaseUntil: null,
                  availableAt: new Date(),
                },
          })
        const updated = cancel
          ? await update(database)
          : await admit(database, ownerId, activeJobs, async (tx, slots) =>
              slots ? update(tx) : (429 as const),
            )
        if (typeof updated === 'number') return sendError(response, updated)
        const current = await database.analysisJob.findFirst({
          where,
          include: jobInclude,
        })
        if (!current) return sendError(response, 404)
        if (updated.count)
          return response.status(cancel ? 200 : 202).json(jobStatus(current))
        if (cancel && current.state === 'CANCELED')
          return response.json(jobStatus(current))
        return sendError(response, 409)
      },
    )
  }

  const sourcesAvailable = async (ownerId: string, sourceIds: string[]) => {
    const allowed = await database.sourceDocument.count({
      where: { id: { in: sourceIds }, ownerId },
    })
    return allowed === sourceIds.length
  }

  const readReport = async (jobId: string, ownerId: string) => {
    const job = await database.analysisJob.findFirst({
      where: jobScope(jobId, ownerId),
      select: {
        state: true,
        sourceIds: true,
        report: true,
        references: jobInclude.references,
        version: jobInclude.version,
      },
    })

    if (!job) return 404 as const
    if (!job.report) return 409 as const
    if (!(await sourcesAvailable(ownerId, job.sourceIds))) return 404 as const
    return {
      ...job,
      report: job.report,
      saved: job.report.payload as unknown as SavedReport,
    }
  }

  router.use(
    '/:jobId/report/shares',
    reportShareManagement(database, origin, readReport),
  )

  router.get('/:jobId/report', async (request, response) => {
    const params = jobParams.safeParse(request.params)
    if (!params.success) return sendError(response, 404)
    const ownerId: string = response.locals.user.id
    const job = await readReport(params.data.jobId, ownerId)
    if (typeof job === 'number') return sendError(response, job)
    const { scoreText, ...evidence } = job.saved
    return response.json({
      jobId: job.report.jobId,
      createdAt: job.report.createdAt,
      documentMarkers: {
        quotations: scoreText.quotations,
        bibliography: scoreText.bibliography,
      },
      ...evidence,
    })
  })

  const submittedSnapshot = async (ownerId: string, report: SavedReport) => {
    const { documentId, versionId, submittedFileSha256 } = report
    const snapshot = await documentText(
      database,
      ownerId,
      documentId,
      versionId,
    )
    return (
      snapshot && {
        data:
          snapshot.fileSha256 === submittedFileSha256
            ? snapshot.data
            : undefined,
      }
    )
  }

  const submittedCitations = async (ownerId: string, report: SavedReport) => {
    const snapshot = await submittedSnapshot(ownerId, report)
    return (
      snapshot && {
        text: snapshot.data?.text,
        data:
          snapshot.data &&
          readCitationData(
            snapshot.data.citationExtraction,
            snapshot.data.text,
          ),
      }
    )
  }

  const citationReport =
    (linking: boolean): RequestHandler =>
    async (request, response) => {
      const params = jobParams.safeParse(request.params)
      if (!params.success) return sendError(response, 404)
      const query = citationQuery.safeParse(request.query)
      if (!query.success) return sendError(response, 400)
      const ownerId: string = response.locals.user.id
      const job = await readReport(params.data.jobId, ownerId)
      if (typeof job === 'number') return sendError(response, job)
      const { documentId, versionId } = job.saved
      const submission = await submittedCitations(ownerId, job.saved)
      if (!submission) return sendError(response, 404)
      const { data } = submission
      const { citationOffset = 0, referenceOffset = 0 } = query.data
      const page = {
        jobId: job.report.jobId,
        documentId,
        versionId,
        status: data ? 'available' : 'unavailable',
        profile: data?.profile ?? null,
        bibliographySection: data?.bibliographySection ?? null,
        truncated: data?.truncated ?? false,
        citationCount: data?.citations.length ?? 0,
        referenceCount: data?.references.length ?? 0,
        nextCitationOffset:
          data && data.citations.length > citationOffset + pageSize
            ? citationOffset + pageSize
            : null,
        nextReferenceOffset:
          data && data.references.length > referenceOffset + pageSize
            ? referenceOffset + pageSize
            : null,
      }
      if (linking) {
        const links =
          data &&
          linkCitationPage(data, citationOffset, referenceOffset, pageSize)
        return response.json({
          ...page,
          linkProfile: links ? citationLinkProfile : null,
          citationCounts: links?.citationCounts ?? null,
          referenceCounts: links?.referenceCounts ?? null,
          citations: links?.citations ?? [],
          references: links?.references ?? [],
        })
      }
      return response.json({
        ...page,
        citations:
          data?.citations.slice(citationOffset, citationOffset + pageSize) ??
          [],
        references:
          data?.references.slice(referenceOffset, referenceOffset + pageSize) ??
          [],
      })
    }

  router.get('/:jobId/report/citations', citationReport(false))
  router.get('/:jobId/report/citation-links', citationReport(true))

  const verifyReference: RequestHandler = async (request, response) => {
    const params = referenceParams.safeParse(request.params)
    if (!params.success) return sendError(response, 404)
    const { jobId, referenceIndex } = params.data
    const checking = request.method === 'POST'
    if (checking && !request.is('application/json'))
      return sendError(response, 415)
    const consent = checking
      ? referenceConsent.safeParse(request.body).data
      : undefined
    if (checking && !consent) return sendError(response, 400)
    const ownerId: string = response.locals.user.id
    const job = await readReport(jobId, ownerId)
    if (typeof job === 'number') return sendError(response, job)
    const submission = await submittedCitations(ownerId, job.saved)
    if (!submission) return sendError(response, 404)
    if (!submission.data || submission.text === undefined)
      return sendError(response, 409)
    const reference = submission.data.references[referenceIndex]
    if (!reference) return sendError(response, 404)
    const claim = referenceClaim(
      submission.text.slice(...reference.range),
      reference.key,
    )
    const { doi } = claim
    if (consent && consent.doi !== doi) return sendError(response, 400)
    const page = {
      jobId,
      versionId: job.saved.versionId,
      referenceIndex,
      range: reference.range,
      doi,
      providerEnabled: Boolean(discovery),
    }
    response.set('Cache-Control', 'private, no-store')
    const key = { jobId, referenceIndex }
    const readVerification = () =>
      database.referenceVerification.findUnique({
        where: { jobId_referenceIndex: key },
        select: { result: true },
      })
    const saved = doi ? await readVerification() : null
    if (saved) return response.json({ ...page, result: saved.result })
    if (!consent || !discovery || !doi) {
      const reason = !doi ? claim.reason : discovery ? undefined : 'disabled'
      return response.json({ ...page, result: localVerification(reason) })
    }

    const controller = new AbortController()
    const abort = () => controller.abort()
    if (response.destroyed) return
    response.once('close', abort)
    try {
      const lookup = await discovery
        .startJob({
          hasConsent: (provider, operation) =>
            provider === consent.provider && operation === 'doi-lookup',
          signal: controller.signal,
        })
        .run('crossref', { operation: 'doi-lookup', doi })
      if (controller.signal.aborted) return
      if ((await sessionUser(database, request, cookieName))?.id !== ownerId)
        return sendError(response, 401)
      const authorized = await readReport(jobId, ownerId)
      if (typeof authorized === 'number') return sendError(response, authorized)
      if (controller.signal.aborted) return
      const result = providerVerification(claim, lookup)
      if (result.evidence) {
        try {
          const written = await database.referenceVerification.createMany({
            data: { ...key, result },
            skipDuplicates: true,
          })
          if (!written.count) {
            const recorded = await readVerification()
            if (!recorded) return sendError(response, 404)
            return response.json({ ...page, result: recorded.result })
          }
        } catch (error) {
          if (
            error instanceof Prisma.PrismaClientKnownRequestError &&
            error.code === 'P2003'
          )
            return sendError(response, 404)
          throw error
        }
      }
      return response.json({ ...page, result })
    } finally {
      response.off('close', abort)
    }
  }

  const referencePath = '/:jobId/report/references/:referenceIndex/verification'
  router.get(referencePath, verifyReference)
  router.post(referencePath, sameOrigin, json, verifyReference)

  router.get('/:jobId/report/ai-assessment', async (request, response) => {
    const params = jobParams.safeParse(request.params)
    if (!params.success) return sendError(response, 404)
    const ownerId: string = response.locals.user.id
    const { jobId } = params.data
    const job = await readReport(jobId, ownerId)
    if (typeof job === 'number') return sendError(response, job)
    const { documentId, versionId } = job.saved
    const context = { jobId, documentId, versionId, ...aiAssessmentModel }
    const empty = { coverage: null, passages: [] }
    if (!aiAssessmentRelease)
      return response.json({
        ...context,
        ...empty,
        status: 'unavailable',
        reason: 'independent-evaluation-pending',
      })
    if (!assessment)
      return response.json({
        ...context,
        ...empty,
        status: 'unavailable',
        reason: 'service-unavailable',
      })
    if (job.version.mediaType !== 'text/plain')
      return response.json({
        ...context,
        ...empty,
        status: 'unsupported',
        reason: 'unsupported-format',
      })
    const snapshot = await submittedSnapshot(ownerId, job.saved)
    if (!snapshot) return sendError(response, 404)
    if (!snapshot.data?.text)
      return response.json({
        ...context,
        ...empty,
        status: 'unsupported',
        reason: 'no-eligible-passage',
      })

    const controller = new AbortController()
    const close = () => controller.abort()
    if (response.destroyed) return
    response.once('close', close)
    try {
      const { text } = snapshot.data
      // The analyzer recognizes plain-text structure. Use saved quotes as additional exclusions.
      const result = await assessment(
        text,
        snapshot.data.quotations ?? [],
        controller.signal,
      )
      if (controller.signal.aborted) return
      if (!(await sessionUser(database, request, cookieName)))
        return sendError(response, 401)
      const authorized = await readReport(jobId, ownerId)
      if (typeof authorized === 'number') return sendError(response, authorized)
      return response.json({
        ...context,
        ...projectAssessment(
          result,
          aiAssessmentRelease.lower,
          aiAssessmentRelease.upper,
        ),
      })
    } catch {
      if (!controller.signal.aborted)
        return response.json({
          ...context,
          ...empty,
          status: 'unavailable',
          reason: 'service-unavailable',
        })
    } finally {
      response.off('close', close)
    }
  })

  router.get('/:jobId/report/writing', async (request, response) => {
    const params = jobParams.safeParse(request.params)
    if (!params.success) return sendError(response, 404)
    const ownerId: string = response.locals.user.id
    const job = await readReport(params.data.jobId, ownerId)
    if (typeof job === 'number') return sendError(response, job)
    const snapshot = await submittedSnapshot(ownerId, job.saved)
    if (!snapshot) return sendError(response, 404)
    const data =
      snapshot.data &&
      readWritingAnalysis(snapshot.data.writingAnalysis, snapshot.data.text)
    return response.json({
      jobId: job.report.jobId,
      documentId: job.saved.documentId,
      versionId: job.saved.versionId,
      ...(data ?? {
        status: 'unavailable',
        metricsProfile: null,
        feedbackProfile: null,
        metrics: null,
        suggestions: [],
        truncated: false,
      }),
    })
  })

  router.get('/:jobId/report/matches', async (request, response) => {
    const params = jobParams.safeParse(request.params)
    if (!params.success) return sendError(response, 404)
    const job = await readReport(params.data.jobId, response.locals.user.id)
    if (typeof job === 'number') return sendError(response, job)
    const { documentId, versionId, sources } = job.saved
    return response.json({
      jobId: job.report.jobId,
      documentId,
      versionId,
      matches: sources.flatMap(submittedMatches),
    })
  })

  router.get('/:jobId/report/sources', async (request, response) => {
    const params = jobParams.safeParse(request.params)
    if (!params.success) return sendError(response, 404)
    const job = await readReport(params.data.jobId, response.locals.user.id)
    if (typeof job === 'number') return sendError(response, job)
    const { documentId, versionId, sources, scoreText, settings } = job.saved
    const view = prepareSimilarity(scoreText, settings)
    return response.json({
      jobId: job.report.jobId,
      documentId,
      versionId,
      sources: sources.map((source) => {
        const { sourceId, provenance, reference, coverage, external } = source
        const score = view.score([source])
        return {
          sourceId,
          provenance,
          reference,
          external,
          coverage,
          excluded: settings.excludedSourceIds.includes(sourceId),
          matchedWords:
            score.status === 'available' ? score.matchedWords : null,
          matches: submittedMatches(source),
        }
      }),
    })
  })

  router.get(
    '/:jobId/report/sources/:sourceId/matches/:matchIndex',
    async (request, response) => {
      const params = matchParams.safeParse(request.params)
      if (!params.success) return sendError(response, 404)
      const { jobId, sourceId, matchIndex } = params.data
      const ownerId: string = response.locals.user.id
      const job = await readReport(jobId, ownerId)
      if (typeof job === 'number') return sendError(response, job)
      const comparison = await reportComparison(
        database,
        ownerId,
        job.saved,
        sourceId,
        matchIndex,
      )
      if (!comparison) return sendError(response, 404)
      return response.json({ jobId: job.report.jobId, ...comparison })
    },
  )

  router.get('/:jobId/report/overview', async (request, response) => {
    const params = jobParams.safeParse(request.params)
    if (!params.success) return sendError(response, 404)
    const ownerId: string = response.locals.user.id
    const job = await readReport(params.data.jobId, ownerId)
    if (typeof job === 'number') return sendError(response, job)
    const report = job.saved
    const outcomes = (mode: 'exact' | 'nearExact') => ({
      complete: report.sources.filter(
        (source) => source.coverage[mode] === 'complete',
      ).length,
      truncated: report.sources.filter(
        (source) => source.coverage[mode] === 'truncated',
      ).length,
      limited: report.sources.filter(
        (source) => source.coverage[mode] === 'input-limit',
      ).length,
      unavailable: report.sources.filter(
        (source) => source.coverage[mode] === 'unavailable',
      ).length,
    })
    const view = prepareSimilarity(report.scoreText, report.settings)
    const matchedSources = report.sources.filter(
      (source) => view.score([source]).matchedWords > 0,
    ).length
    return response.json({
      jobId: job.report.jobId,
      status: job.state.toLowerCase(),
      documentId: report.documentId,
      documentTitle: job.version.document.title,
      versionId: report.versionId,
      versionNumber: job.version.number,
      createdAt: job.report.createdAt,
      settings: report.settings,
      score: report.initialScore,
      connected: report.connected,
      ...(semantic && job.sourceIds.length ? { semanticAvailable: true } : {}),
      coverage: {
        ...report.coverage,
        matchedSources,
        exact: outcomes('exact'),
        nearExact: outcomes('nearExact'),
      },
    })
  })

  router.post(
    '/:jobId/report/semantic-candidates',
    sameOrigin,
    async (request, response) => {
      const params = jobParams.safeParse(request.params)
      if (!params.success) return sendError(response, 404)
      const ownerId: string = response.locals.user.id
      const job = await readReport(params.data.jobId, ownerId)
      if (typeof job === 'number') return sendError(response, job)
      if (!semantic || !job.sourceIds.length) return sendError(response, 503)
      const { documentId, versionId, submittedFileSha256 } = job.saved
      const version = await documentText(
        database,
        ownerId,
        documentId,
        versionId,
      )
      if (!version) return sendError(response, 404)
      if (!version.data || version.fileSha256 !== submittedFileSha256)
        return sendError(response, 409)
      let results
      try {
        const { text, paragraphs } = version.data
        results = await semantic(
          ownerId,
          job.sourceIds,
          text,
          paragraphs ?? [[0, text.length]],
        )
      } catch {
        return sendError(response, 503)
      }
      const authorized = await database.analysisJob.findFirst({
        where: jobScope(params.data.jobId, ownerId),
        select: { id: true },
      })
      if (!authorized || !(await sourcesAvailable(ownerId, job.sourceIds)))
        return sendError(response, 404)
      return response.json({ jobId: authorized.id, ...results })
    },
  )

  router.get('/:jobId/report/view', async (request, response) => {
    const params = jobParams.safeParse(request.params)
    if (!params.success) return sendError(response, 404)
    const job = await readReport(params.data.jobId, response.locals.user.id)
    if (typeof job === 'number') return sendError(response, job)
    return response.json(
      reportView(job.report.jobId, job.saved, job.saved.settings),
    )
  })

  router.post(
    '/:jobId/report/view',
    sameOrigin,
    json,
    async (request, response) => {
      const params = jobParams.safeParse(request.params)
      if (!params.success) return sendError(response, 404)
      if (!request.is('application/json')) return sendError(response, 415)
      const filters = scoreFilters.safeParse(request.body)
      if (!filters.success) return sendError(response, 400)
      const job = await readReport(params.data.jobId, response.locals.user.id)
      if (typeof job === 'number') return sendError(response, job)
      if (!validSourceExclusions(job.saved, filters.data))
        return sendError(response, 400)
      return response.json(
        reportView(job.report.jobId, job.saved, filters.data),
      )
    },
  )

  router.post(
    '/:jobId/report/export/:format',
    sameOrigin,
    json,
    async (request, response) => {
      const params = exportParams.safeParse(request.params)
      if (!params.success) return sendError(response, 404)
      if (!request.is('application/json')) return sendError(response, 415)
      const input = exportRequest.safeParse(request.body)
      if (!input.success) return sendError(response, 400)
      const ownerId: string = response.locals.user.id
      const { jobId, format } = params.data
      const job = await readReport(jobId, ownerId)
      if (typeof job === 'number') return sendError(response, job)
      const { saved, state, report, version } = job
      if (state !== 'COMPLETE' && state !== 'PARTIAL')
        return sendError(response, 409)
      const filters = input.data.filters ?? saved.settings
      if (!validSourceExclusions(saved, filters))
        return sendError(response, 400)
      if (reportExports >= 2) {
        response.set('Retry-After', '2')
        return sendError(response, 503)
      }
      reportExports++
      try {
        const submission = await documentText(
          database,
          ownerId,
          saved.documentId,
          saved.versionId,
        )
        if (!submission) return sendError(response, 404)
        const exportInput = {
          jobId: report.jobId,
          report: saved,
          filters,
          createdAt: report.createdAt,
          versionNumber: version.number,
          status: state,
          submittedText:
            submission.fileSha256 === saved.submittedFileSha256
              ? submission.data?.text
              : undefined,
        }
        const bytes =
          format === 'pdf'
            ? await renderReportPdf(exportInput)
            : Buffer.from(renderReportExport(format, exportInput))
        const [owned, sourcesOwned] = await Promise.all([
          database.analysisJob.findFirst({
            where: { ...jobScope(jobId, ownerId), report: { isNot: null } },
            select: { id: true },
          }),
          sourcesAvailable(ownerId, job.sourceIds),
        ])
        if (!owned || !sourcesOwned) return sendError(response, 404)
        response.set({
          'Content-Type':
            format === 'pdf'
              ? 'application/pdf'
              : `${exportMediaTypes[format]}; charset=utf-8`,
          'Content-Disposition': `attachment; filename="textora-similarity-report${format === 'print' ? '-print.html' : `.${format}`}"`,
          'Content-Length': String(bytes.length),
          'Content-Security-Policy':
            "sandbox; default-src 'none'; style-src 'unsafe-inline'",
          'X-Content-Type-Options': 'nosniff',
        })
        response.end(bytes)
      } finally {
        reportExports--
      }
    },
  )

  router.post(
    '/:jobId/report/score',
    sameOrigin,
    json,
    async (request, response) => {
      const params = jobParams.safeParse(request.params)
      if (!params.success) return sendError(response, 404)
      if (!request.is('application/json')) return sendError(response, 415)
      const filters = scoreFilters.safeParse(request.body)
      if (!filters.success) return sendError(response, 400)
      const ownerId: string = response.locals.user.id
      const job = await readReport(params.data.jobId, ownerId)
      if (typeof job === 'number') return sendError(response, job)
      const selectedIds = new Set([
        ...job.sourceIds,
        ...job.references.map((ref) => ref.versionId),
      ])
      if (filters.data.excludedSourceIds.some((id) => !selectedIds.has(id)))
        return sendError(response, 400)
      const report = job.saved
      return response.json({
        filters: filters.data,
        score: calculateSimilarity(
          report.scoreText,
          report.sources,
          filters.data,
        ),
      })
    },
  )
  return router
}
