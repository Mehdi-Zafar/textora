import process from 'node:process'
import { createApp } from './app.js'
import { ConfigurationError, loadConfig } from './config.js'
import { connectDatabase, databaseReady } from './database.js'
import { createLogger } from './logger.js'
import { apiRoutes } from './routes.js'
import { LocalBlobStorage } from './storage.js'

try {
  const config = loadConfig(process.env)
  const { host, port, logLevel, databaseUrl, storageDir } = config
  const logger = createLogger(logLevel)
  const database = databaseUrl ? connectDatabase(databaseUrl) : undefined
  const storage =
    database && storageDir ? new LocalBlobStorage(storageDir) : undefined
  const routes = await apiRoutes(config, database, storage)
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
