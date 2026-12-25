import type { PrismaClient } from './generated/prisma/client.js'
import {
  savedScoreSummary,
  savedSourceCoverage,
} from './saved-report-summary.js'
import { scoreFilters } from './similarity-score.js'
import { compareVersionText } from './version-diff.js'

type VersionRow = {
  versionId: string
  number: number
  text: string | null
  jobId: string | null
  reportStatus: 'complete' | 'partial' | null
  reportAt: Date | null
  score: unknown
  coverage: unknown
  settings: unknown
}

function summarize(row: VersionRow) {
  const settings = scoreFilters.safeParse(row.settings).data
  return {
    versionId: row.versionId,
    number: row.number,
    report:
      row.jobId && row.reportStatus && row.reportAt
        ? {
            jobId: row.jobId,
            status: row.reportStatus,
            createdAt: row.reportAt,
            similarityPercentage:
              savedScoreSummary.safeParse(row.score).data?.percentage ?? null,
            coverage: savedSourceCoverage.safeParse(row.coverage).data ?? null,
            settings: settings
              ? {
                  minimumMatchWords: settings.minimumMatchWords,
                  matchTypes: settings.matchTypes,
                  excludeQuotations: settings.excludeQuotations,
                  excludeBibliography: settings.excludeBibliography,
                  excludedSourceCount: settings.excludedSourceIds.length,
                }
              : null,
          }
        : null,
  }
}

export async function compareVersions(
  database: PrismaClient,
  ownerId: string,
  documentId: string,
  beforeId: string,
  afterId: string,
) {
  // Match the report detail scope before selecting the latest accessible saved result per version.
  const rows = await database.$queryRaw<VersionRow[]>`
    SELECT version.id AS "versionId", version.number,
      CASE WHEN extraction.status = 'ready'
        AND jsonb_typeof(extraction.result->'text') = 'string'
        THEN extraction.result->>'text' END AS text,
      saved."jobId", saved."reportStatus", saved."reportAt", saved.score,
      saved.coverage, saved.settings
    FROM "DocumentVersion" version
    JOIN "Document" document ON document.id = version."documentId"
    LEFT JOIN "DocumentExtraction" extraction ON extraction."versionId" = version.id
    LEFT JOIN LATERAL (
      SELECT job.id AS "jobId", lower(job.state::text) AS "reportStatus",
        report."createdAt" AS "reportAt", report.payload->'initialScore' AS score,
        report.payload->'coverage' AS coverage, report.payload->'settings' AS settings
      FROM "AnalysisJob" job
      JOIN "SimilarityReport" report ON report."jobId" = job.id
      WHERE job."versionId" = version.id AND job."ownerId" = document."ownerId"
        AND job.state IN ('COMPLETE', 'PARTIAL')
        AND NOT EXISTS (
          SELECT 1 FROM "AnalysisReference" ref
          JOIN "DocumentVersion" input_version ON input_version.id = ref."versionId"
          JOIN "Document" input_document ON input_document.id = input_version."documentId"
          WHERE ref."jobId" = job.id
            AND (input_document."ownerId" <> document."ownerId" OR input_document.state <> 'READY')
        )
        AND (SELECT count(*) FROM "SourceDocument" source
          WHERE source."ownerId" = document."ownerId" AND source.id = ANY(job."sourceIds")
        ) = cardinality(job."sourceIds")
      ORDER BY report."createdAt" DESC, job.id DESC
      LIMIT 1
    ) saved ON true
    WHERE document.id = ${documentId}::uuid AND document."ownerId" = ${ownerId}::uuid
      AND document.state = 'READY' AND version.id IN (${beforeId}::uuid, ${afterId}::uuid)
  `
  const before = rows.find((row) => row.versionId === beforeId)
  const after = rows.find((row) => row.versionId === afterId)
  if (!before || !after) return null
  return {
    before: summarize(before),
    after: summarize(after),
    text: compareVersionText(before.text, after.text),
  }
}
