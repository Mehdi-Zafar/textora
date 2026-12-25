import {
  pendingDeliveries,
  processDelivery,
  writeWorkerHeartbeat,
  type ComparisonClient,
  type ConnectedAnalysis,
  type connectDatabase,
  type createLogger,
  type Delivery,
} from '@textora/api/analysis-runtime'
import { setTimeout as delay } from 'node:timers/promises'
import { Queue, Worker, type RedisOptions } from 'bullmq'

export const queueName = 'textora-local-analysis'

function redisOptions(value: string): RedisOptions {
  const url = new URL(value)
  if (
    !['redis:', 'rediss:'].includes(url.protocol) ||
    !url.hostname ||
    !/^\/?\d*$/.test(url.pathname) ||
    url.hash ||
    url.search
  ) {
    throw new Error('Invalid Redis configuration.')
  }
  return {
    host: url.hostname.replace(/^\[|\]$/g, ''),
    port: Number(url.port || 6379),
    db: Number(url.pathname.slice(1) || 0),
    username: decodeURIComponent(url.username) || undefined,
    password: decodeURIComponent(url.password) || undefined,
    ...(url.protocol === 'rediss:' ? { tls: {} } : {}),
    connectTimeout: 3000,
  }
}

const uuid =
  /^[a-f0-9]{8}-[a-f0-9]{4}-4[a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}$/i
export function startAnalysisWorker(
  database: ReturnType<typeof connectDatabase>,
  client: ComparisonClient,
  redisUrl: string,
  logger: ReturnType<typeof createLogger>,
  discover?: ConnectedAnalysis,
) {
  const connection = redisOptions(redisUrl)
  const queue = new Queue<Delivery>(queueName, {
    connection: {
      ...connection,
      maxRetriesPerRequest: 1,
      enableOfflineQueue: false,
    },
    defaultJobOptions: { removeOnComplete: true, removeOnFail: true },
  })
  const worker = new Worker<Delivery>(
    queueName,
    async ({ data }) => {
      if (
        !data ||
        typeof data.id !== 'string' ||
        !uuid.test(data.id) ||
        !Number.isSafeInteger(data.generation) ||
        data.generation < 0
      )
        return
      await processDelivery(database, client, data, () => stopping, discover)
    },
    {
      connection: { ...connection, maxRetriesPerRequest: null },
      concurrency: 1,
    },
  )
  const logQueueFailure = () =>
    logger.warn({ code: 'QUEUE_UNAVAILABLE' }, 'analysis_queue_error')
  queue.on('error', logQueueFailure)
  worker.on('error', logQueueFailure)
  worker.on('failed', () =>
    logger.warn({ code: 'DELIVERY_FAILED' }, 'analysis_delivery_error'),
  )

  let stopping = false
  let timer: ReturnType<typeof setTimeout> | undefined
  let dispatching: Promise<void> | undefined
  let queueProbe: Promise<boolean> | undefined
  let nextHeartbeat = 0

  function redisReady() {
    // Reuse a pending probe if the connection is stuck waiting for a reply.
    queueProbe ??= queue
      .getJobCountByTypes('waiting')
      .then(() => true)
      .catch(() => false)
      .finally(() => {
        queueProbe = undefined
      })
    return Promise.race([queueProbe, delay(2000, false, { ref: false })])
  }

  function schedule() {
    dispatching = runCycle().finally(() => {
      if (!stopping) timer = setTimeout(schedule, 2000)
    })
  }
  async function runCycle() {
    const dispatched = await dispatch()
    if (stopping || Date.now() < nextHeartbeat) return
    nextHeartbeat = Date.now() + 10_000
    try {
      await writeWorkerHeartbeat(database, await redisReady(), dispatched)
    } catch {
      logger.warn(
        { code: 'HEARTBEAT_UNAVAILABLE' },
        'analysis_heartbeat_failed',
      )
    }
  }
  async function dispatch() {
    try {
      const pending = await pendingDeliveries(database)
      if (pending.length && !stopping)
        await queue.addBulk(
          pending.map((data) => ({
            name: 'compare',
            data,
            opts: { jobId: `${data.id}-${data.generation}` },
          })),
        )
      return true
    } catch {
      logQueueFailure()
      return false
    }
  }
  schedule()
  return async () => {
    stopping = true
    if (timer) clearTimeout(timer)
    await dispatching
    await Promise.all([worker.close(), queue.close()])
  }
}
