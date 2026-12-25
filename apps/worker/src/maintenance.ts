import type { createLogger } from '@textora/api/analysis-runtime'

const interval = 60 * 60 * 1000
const retryDelay = 5 * 60 * 1000

export function startMaintenance(
  run: () => Promise<{ complete: boolean; failed: string[] }>,
  logger: ReturnType<typeof createLogger>,
) {
  let stopping = false
  let timer: ReturnType<typeof setTimeout> | undefined
  let running: Promise<void> | undefined

  async function cycle() {
    let complete = false
    try {
      const result = await run()
      complete = result.complete
      if (complete) logger.info('maintenance_completed')
      else
        logger.warn(
          { code: 'MAINTENANCE_INCOMPLETE', tasks: result.failed },
          'maintenance_incomplete',
        )
    } catch {
      logger.warn({ code: 'MAINTENANCE_UNAVAILABLE' }, 'maintenance_failed')
    }
    if (!stopping) timer = setTimeout(start, complete ? interval : retryDelay)
  }
  function start() {
    running = cycle()
  }
  start()
  return async () => {
    stopping = true
    clearTimeout(timer)
    await running
  }
}
