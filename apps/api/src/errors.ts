import type { Response } from 'express'

const errors = {
  400: {
    code: 'INVALID_REQUEST',
    message: 'Check the request body and try again.',
  },
  401: {
    code: 'UNAUTHORIZED',
    message: 'Valid sign-in credentials or a session are required.',
  },
  403: { code: 'FORBIDDEN', message: 'The request origin is not allowed.' },
  404: { code: 'NOT_FOUND', message: 'Route not found.' },
  405: { code: 'METHOD_NOT_ALLOWED', message: 'Method not allowed.' },
  409: {
    code: 'ANALYSIS_CONFLICT',
    message: 'The analysis cannot perform this operation in its current state.',
  },
  413: { code: 'PAYLOAD_TOO_LARGE', message: 'The request body is too large.' },
  415: {
    code: 'UNSUPPORTED_MEDIA_TYPE',
    message: 'The request media type or encoding is unsupported.',
  },
  422: {
    code: 'INVALID_DOCUMENT',
    message: 'The document does not match a supported format or is malformed.',
  },
  429: { code: 'RATE_LIMITED', message: 'Too many requests. Try again later.' },
  500: { code: 'INTERNAL_ERROR', message: 'An internal error occurred.' },
  503: { code: 'SERVICE_UNAVAILABLE', message: 'The service is unavailable.' },
} as const

export function sendError(
  response: Response,
  status: keyof typeof errors,
  details: { code: string; message: string } = errors[status],
) {
  response.status(status).json({
    error: { ...details, requestId: response.get('X-Request-ID') },
  })
}
