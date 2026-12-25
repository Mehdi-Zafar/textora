import { Router } from 'express'
import { requireSession, sessionCookieName } from './auth.js'
import { sendError } from './errors.js'
import { Prisma, type PrismaClient } from './generated/prisma/client.js'
import { activeJobStates } from './local-analysis.js'
import {
  savedScoreSummary,
  savedSourceCoverage,
} from './saved-report-summary.js'

const reportLimit = 5
const activityLimit = 8

type ReportRow = {
  jobId: string
  title: string
  versionNumber: number
  status: 'complete' | 'partial'
  createdAt: string
  score: unknown
  coverage: unknown
}
type Activity = {
  kind: 'document-added' | 'analysis-queued' | 'report-saved'
  id: string
  title: string
  at: string
}
type DashboardRow = {
  counts: {
    documents: number
    analyses: number
    activeAnalyses: number
    reports: number
  }
  reports: ReportRow[]
  activity: Activity[]
}

async function readDashboard(database: PrismaClient, ownerId: string) {
  // Match ownedAnalysis and readReport while counting and paging in one snapshot.
  const [snapshot] = await database.$queryRaw<DashboardRow[]>`
    WITH ready_documents AS (
      SELECT document.id, document.title, document."createdAt"
      FROM "Document" document
      WHERE document."ownerId" = ${ownerId}::uuid AND document.state = 'READY'
    ), library AS (
      SELECT document.* FROM ready_documents document
      WHERE EXISTS (
        SELECT 1 FROM "DocumentVersion" version WHERE version."documentId" = document.id
      )
    ), owned_jobs AS (
      SELECT job.id, job.state, job."sourceIds", job."createdAt", document.title,
        version.number AS "versionNumber"
      FROM "AnalysisJob" job
      JOIN "DocumentVersion" version ON version.id = job."versionId"
      JOIN ready_documents document ON document.id = version."documentId"
      WHERE job."ownerId" = ${ownerId}::uuid AND NOT EXISTS (
        SELECT 1 FROM "AnalysisReference" ref
        JOIN "DocumentVersion" ref_version ON ref_version.id = ref."versionId"
        WHERE ref."jobId" = job.id AND NOT EXISTS (
          SELECT 1 FROM ready_documents ref_document WHERE ref_document.id = ref_version."documentId"
        )
      )
    ), visible_reports AS (
      SELECT job.id AS "jobId", saved."createdAt", job.title, job."versionNumber",
        lower(job.state::text) AS status
      FROM "SimilarityReport" saved
      JOIN owned_jobs job ON job.id = saved."jobId"
      WHERE job.state IN ('COMPLETE', 'PARTIAL') AND (
        SELECT count(*) FROM "SourceDocument" source
        WHERE source."ownerId" = ${ownerId}::uuid AND source.id = ANY(job."sourceIds")
      ) = cardinality(job."sourceIds")
    ), report_summaries AS (
      SELECT latest.*, jsonb_build_object(
        'profile', saved.payload #> '{initialScore,profile}',
        'status', saved.payload #> '{initialScore,status}',
        'percentage', saved.payload #> '{initialScore,percentage}'
      ) AS score, jsonb_build_object(
        'comparedSources', saved.payload #> '{coverage,comparedSources}',
        'requestedSources', saved.payload #> '{coverage,requestedSources}'
      ) AS coverage
      FROM (
        SELECT * FROM visible_reports ORDER BY "createdAt" DESC, "jobId" DESC LIMIT ${reportLimit}
      ) latest
      JOIN "SimilarityReport" saved ON saved."jobId" = latest."jobId"
    ), activity AS (
      SELECT 'document-added' AS kind, id, title, "createdAt" AS at FROM library
      UNION ALL
      SELECT 'analysis-queued', id, title, "createdAt" FROM owned_jobs
      UNION ALL
      SELECT 'report-saved', "jobId", title, "createdAt" FROM visible_reports
    ), latest_activity AS (
      SELECT * FROM activity ORDER BY at DESC, kind ASC, id DESC LIMIT ${activityLimit}
    )
    SELECT jsonb_build_object(
      'documents', (SELECT count(*) FROM library),
      'analyses', (SELECT count(*) FROM owned_jobs),
      'activeAnalyses', (SELECT count(*) FROM owned_jobs WHERE state::text IN (${Prisma.join(activeJobStates)})),
      'reports', (SELECT count(*) FROM visible_reports)
    ) AS counts,
      coalesce((SELECT jsonb_agg(summary ORDER BY "createdAt" DESC, "jobId" DESC)
        FROM report_summaries summary), '[]'::jsonb) AS reports,
      coalesce((SELECT jsonb_agg(event ORDER BY at DESC, kind ASC, id DESC)
        FROM latest_activity event), '[]'::jsonb) AS activity
  `
  if (!snapshot) throw new Error('Dashboard snapshot is missing')
  return {
    ownerId,
    counts: snapshot.counts,
    reports: snapshot.reports.map(
      ({ score, coverage, createdAt, ...report }) => ({
        ...report,
        createdAt: new Date(createdAt),
        similarityPercentage:
          savedScoreSummary.safeParse(score).data?.percentage ?? null,
        coverage: savedSourceCoverage.safeParse(coverage).data ?? null,
      }),
    ),
    activity: snapshot.activity.map(({ at, ...event }) => ({
      ...event,
      at: new Date(at),
    })),
  }
}

export function dashboardRoutes(
  database: PrismaClient | undefined,
  origin: string,
) {
  const router = Router({ caseSensitive: true, strict: true })
  if (!database) {
    router.get('/', (_request, response) => sendError(response, 503))
    return router
  }
  router.get(
    '/',
    requireSession(database, sessionCookieName(origin)),
    async (request, response) => {
      if (Object.keys(request.query).length) return sendError(response, 400)
      return response.json(
        await readDashboard(database, response.locals.user.id),
      )
    },
  )
  return router
}
