import { randomUUID } from 'node:crypto'
import { performance } from 'node:perf_hooks'
import express, { Router, type ErrorRequestHandler } from 'express'
import type { Logger } from 'pino'
import { sendError } from './errors.js'
import { LimitError } from './quotas.js'
import { StorageError } from './storage.js'

function healthRoutes(isReady: () => Promise<boolean>) {
  const router = Router({ caseSensitive: true, strict: true })

  for (const [path, status] of [
    ['/health/live', 'ok'],
    ['/health/ready', 'ready'],
  ] as const) {
    router
      .route(path)
      .get(async (_request, response) => {
        if (status === 'ready' && !(await isReady())) {
          sendError(response, 503)
          return
        }
        response.json({ status })
      })
      .all((_request, response) => {
        response.set('Allow', 'GET, HEAD')
        sendError(response, 405)
      })
  }

  return router
}

// Responses hold private data and are never documents, frames or shared resources.
const securityHeaders = {
  'Cache-Control': 'no-store',
  'Content-Security-Policy': "default-src 'none'; frame-ancestors 'none'",
  'Cross-Origin-Resource-Policy': 'same-origin',
  'Referrer-Policy': 'no-referrer',
  'X-Content-Type-Options': 'nosniff',
}

const parserErrors = new Map([
  ['entity.parse.failed', 400],
  ['request.size.invalid', 400],
  ['entity.too.large', 413],
  ['charset.unsupported', 415],
  ['encoding.unsupported', 415],
] as const)

export function createApp(
  logger: Logger,
  routes = Router(),
  isReady: () => Promise<boolean> = async () => true,
) {
  const app = express()
  app.disable('x-powered-by')

  app.use((_request, response, next) => {
    const requestId = randomUUID()
    const startedAt = performance.now()
    response.set({ ...securityHeaders, 'X-Request-ID': requestId })
    response.once('finish', () => {
      logger.info(
        {
          requestId,
          statusCode: response.statusCode,
          durationMs: Math.round(performance.now() - startedAt),
        },
        'request_completed',
      )
    })
    next()
  })

  app.use(healthRoutes(isReady), routes)
  app.use((_request, response) => sendError(response, 404))
  const handleError: ErrorRequestHandler = (
    error: unknown,
    _request,
    response,
    next,
  ) => {
    if (response.headersSent) {
      next(new Error('Response could not be completed.'))
      return
    }
    if (error instanceof LimitError) {
      sendError(response, 409, error.details)
      return
    }
    if (error instanceof StorageError) {
      logger.error(
        {
          requestId: response.get('X-Request-ID'),
          code: 'STORAGE_UNAVAILABLE',
        },
        'request_failed',
      )
      sendError(response, 503)
      return
    }
    if (
      error instanceof URIError &&
      'status' in error &&
      error.status === 400
    ) {
      sendError(response, 400)
      return
    }
    for (const [type, status] of parserErrors) {
      if (
        error &&
        typeof error === 'object' &&
        'type' in error &&
        error.type === type
      ) {
        sendError(response, status)
        return
      }
    }
    logger.error(
      { requestId: response.get('X-Request-ID'), code: 'INTERNAL_ERROR' },
      'request_failed',
    )
    sendError(response, 500)
  }
  app.use(handleError)
  return app
}
