import { Router } from 'express'
import { adminRoutes, analyzerReadiness } from './admin-routes.js'
import { aiAssessmentClient, aiAssessmentRelease } from './ai-assessment.js'
import { analysisRoutes } from './analysis-routes.js'
import { authRoutes } from './auth.js'
import { comparisonClient } from './comparison-client.js'
import { comparisonRoutes } from './comparison-routes.js'
import type { loadConfig } from './config.js'
import { dashboardRoutes } from './dashboard-routes.js'
import {
  createDiscoveryRuntime,
  enabledSearchProviders,
} from './discovery-runtime.js'
import { documentRoutes } from './document-routes.js'
import { createUploadHandlers } from './document-upload.js'
import { embeddingClient } from './embedding-client.js'
import { extractionClient } from './extraction.js'
import type { PrismaClient } from './generated/prisma/client.js'
import { reportShareAccess } from './report-shares.js'
import { SemanticIndex } from './semantic-index.js'
import { semanticReview, semanticReviewReleased } from './semantic-review.js'
import { sourceRoutes } from './source-routes.js'
import type { LocalBlobStorage } from './storage.js'

/** Every API route, so the security suite checks what the server mounts. */
export async function apiRoutes(
  {
    origin,
    limits,
    retentionDays,
    analysisUrl,
    analysisToken,
    semanticIndexEnabled,
    discovery,
  }: ReturnType<typeof loadConfig>,
  database: PrismaClient | undefined,
  storage: LocalBlobStorage | undefined,
) {
  const analyzer = analysisUrl ?? 'http://127.0.0.1:8000'
  const embed =
    semanticIndexEnabled && analysisToken
      ? embeddingClient(analyzer, analysisToken)
      : undefined
  const upload = createUploadHandlers(
    analysisToken ? extractionClient(analyzer, analysisToken) : undefined,
  )
  return Router()
    .use(
      '/v1/auth',
      await authRoutes(database, origin, storage, { limits, retentionDays }),
    )
    .use(
      '/v1/admin',
      adminRoutes(database, origin, discovery, {
        analyzer: analysisToken ? analyzerReadiness(analyzer) : undefined,
        storage: storage ? () => storage.isReady() : undefined,
      }),
    )
    .use('/v1/report-shares', reportShareAccess(database, origin))
    .use('/v1/dashboard', dashboardRoutes(database, origin))
    .use(
      '/v1/documents',
      documentRoutes(database, storage, origin, upload, limits),
    )
    .use(
      '/v1/documents',
      comparisonRoutes(
        database,
        origin,
        analysisToken ? comparisonClient(analyzer, analysisToken) : undefined,
      ),
    )
    .use(
      '/v1/sources',
      sourceRoutes(
        database,
        origin,
        upload,
        database && embed ? new SemanticIndex(database, embed) : undefined,
        limits,
      ),
    )
    .use(
      '/v1/analysis-jobs',
      analysisRoutes(
        database,
        origin,
        Boolean(analysisToken),
        enabledSearchProviders(discovery),
        database && embed && semanticReviewReleased
          ? semanticReview(database, embed)
          : undefined,
        discovery.enabled && discovery.crossref.enabled
          ? createDiscoveryRuntime(discovery, fetch, undefined, database)
          : undefined,
        aiAssessmentRelease && analysisToken
          ? aiAssessmentClient(analyzer, analysisToken)
          : undefined,
        limits.activeJobs,
      ),
    )
}
