import process from 'node:process'
import { Router } from 'express'
import { adminRoutes, analyzerReadiness } from './admin-routes.js'
import { analysisRoutes } from './analysis-routes.js'
import { aiAssessmentClient, aiAssessmentRelease } from './ai-assessment.js'
import { createApp } from './app.js'
import { authRoutes } from './auth.js'
import { comparisonClient } from './comparison-client.js'
import { comparisonRoutes } from './comparison-routes.js'
import { ConfigurationError, loadConfig } from './config.js'
import { dashboardRoutes } from './dashboard-routes.js'
import { connectDatabase, databaseReady } from './database.js'
import { documentRoutes } from './document-routes.js'
import {
  createDiscoveryRuntime,
  enabledSearchProviders,
} from './discovery-runtime.js'
import { embeddingClient } from './embedding-client.js'
import { createUploadHandlers } from './document-upload.js'
import { extractionClient } from './extraction.js'
import { reportShareAccess } from './report-shares.js'
import { createLogger } from './logger.js'
import { SemanticIndex } from './semantic-index.js'
import { semanticReview, semanticReviewReleased } from './semantic-review.js'
import { sourceRoutes } from './source-routes.js'
import { LocalBlobStorage } from './storage.js'

try {
  const {
    host,
    port,
    logLevel,
    origin,
    databaseUrl,
    storageDir,
    limits,
    retentionDays,
    analysisUrl,
    analysisToken,
    semanticIndexEnabled,
    discovery,
  } = loadConfig(process.env)
  const logger = createLogger(logLevel)
  const database = databaseUrl ? connectDatabase(databaseUrl) : undefined
  const storage =
    database && storageDir ? new LocalBlobStorage(storageDir) : undefined
  const analyzer = analysisUrl ?? 'http://127.0.0.1:8000'
  const embed =
    semanticIndexEnabled && analysisToken
      ? embeddingClient(analyzer, analysisToken)
      : undefined
  const upload = createUploadHandlers(
    analysisToken ? extractionClient(analyzer, analysisToken) : undefined,
  )
  const routes = Router()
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
  const ready = database
    ? async () =>
        (await databaseReady(database)) &&
        (!storage || (await storage.isReady()))
    : undefined

  const server = createApp(logger, routes, ready).listen(
    port,
    host,
    (error?: Error) => {
      if (error) {
        logger.error({ code: 'LISTEN_FAILED' }, 'service_start_failed')
        process.exitCode = 1
        void database?.$disconnect()
        return
      }

      logger.info({ host, port }, 'service_started')
    },
  )
  server.requestTimeout = 45_000
  for (const signal of ['SIGINT', 'SIGTERM'] as const) {
    process.once(signal, () => server.close(() => void database?.$disconnect()))
  }
} catch (error) {
  const logger = createLogger()
  if (error instanceof ConfigurationError) {
    logger.error(
      { code: 'INVALID_CONFIGURATION', fields: error.fields },
      'service_start_failed',
    )
  } else {
    logger.error({ code: 'STARTUP_FAILED' }, 'service_start_failed')
  }
  process.exitCode = 1
}
