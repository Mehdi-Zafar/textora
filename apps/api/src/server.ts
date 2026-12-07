import process from 'node:process'
import { Router } from 'express'
import { createApp } from './app.js'
import { authRoutes } from './auth.js'
import { ConfigurationError, loadConfig } from './config.js'
import { connectDatabase, databaseReady } from './database.js'
import { documentRoutes } from './document-routes.js'
import { extractionClient } from './extraction.js'
import { createLogger } from './logger.js'
import { LocalBlobStorage } from './storage.js'

try {
  const {
    host,
    port,
    logLevel,
    origin,
    databaseUrl,
    storageDir,
    analysisUrl,
    analysisToken,
  } = loadConfig(process.env)
  const logger = createLogger(logLevel)
  const database = databaseUrl ? connectDatabase(databaseUrl) : undefined
  const storage =
    database && storageDir ? new LocalBlobStorage(storageDir) : undefined
  const routes = Router()
    .use('/v1/auth', await authRoutes(database, origin))
    .use(
      '/v1/documents',
      documentRoutes(
        database,
        storage,
        origin,
        analysisToken
          ? extractionClient(
              analysisUrl ?? 'http://127.0.0.1:8000',
              analysisToken,
            )
          : undefined,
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
