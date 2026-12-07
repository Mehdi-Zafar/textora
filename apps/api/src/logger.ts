import pino, { type DestinationStream } from 'pino'

export function createLogger(level = 'info', destination?: DestinationStream) {
  return pino(
    {
      base: { service: 'textora-api' },
      formatters: { level: (label) => ({ level: label }) },
      level,
    },
    destination,
  )
}
