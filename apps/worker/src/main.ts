import process from 'node:process'
import {
  comparisonClient,
  connectedAnalysis,
  extractionClient,
  connectDatabase,
  createLogger,
  loadConfig,
  LocalBlobStorage,
  runMaintenance,
} from '@textora/api/analysis-runtime'
import { startMaintenance } from './maintenance.js'
import { startAnalysisWorker } from './worker.js'

const logger = createLogger()
try {
  const {
    databaseUrl,
    storageDir,
    retentionDays,
    analysisUrl,
    analysisToken,
    discovery,
  } = loadConfig(process.env)
  const redisUrl = process.env.REDIS_URL
  if (!databaseUrl || !analysisToken || !redisUrl)
    throw new Error('Incomplete worker configuration.')
  const database = connectDatabase(databaseUrl)
  const client = comparisonClient(
    analysisUrl ?? 'http://127.0.0.1:8000',
    analysisToken,
  )
  const extract = extractionClient(
    analysisUrl ?? 'http://127.0.0.1:8000',
    analysisToken,
  )
  const stop = startAnalysisWorker(
    database,
    client,
    redisUrl,
    logger,
    connectedAnalysis(database, discovery, extract),
  )
  const storage = storageDir ? new LocalBlobStorage(storageDir) : undefined
  const stopMaintenance = startMaintenance(
    () => runMaintenance(database, storage, { retentionDays }),
    logger,
  )
  logger.info('analysis_worker_started')
  let stopping = false
  async function shutdown() {
    if (stopping) return
    stopping = true
    try {
      await Promise.all([stop(), stopMaintenance()])
    } finally {
      await database.$disconnect()
    }
  }
  for (const signal of ['SIGINT', 'SIGTERM'] as const) {
    process.once(signal, () => {
      void shutdown().catch(() => {
        logger.error(
          { code: 'SHUTDOWN_FAILED' },
          'analysis_worker_shutdown_failed',
        )
        process.exitCode = 1
      })
    })
  }
} catch {
  logger.error(
    { code: 'WORKER_CONFIGURATION_FAILED' },
    'analysis_worker_start_failed',
  )
  process.exitCode = 1
}
