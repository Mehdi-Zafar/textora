import { z } from 'zod'

const readiness = z.enum(['ready', 'unavailable', 'not-configured', 'unknown'])
const date = z.iso.datetime()
const count = z.number().int().nonnegative()

export const administrationHealth = z.object({
  observedAt: date,
  services: z.object({
    api: readiness,
    postgresql: readiness,
    analyzer: readiness,
    storage: readiness,
    redis: readiness,
  }),
  worker: z.object({
    status: z.enum(['online', 'stale', 'unobserved']),
    observedAt: date.nullable(),
    dispatch: readiness,
  }),
  backlog: z.object({
    queued: count,
    readyToDispatch: count,
    running: count,
    expiredLeases: count,
    complete: count,
    partial: count,
    failed: count,
    canceled: count,
    oldestQueuedAt: date.nullable(),
  }),
  accounts: z.object({
    active: count,
    administrators: count,
    pendingDeletion: count,
  }),
  stored: z.object({
    documents: count,
    sources: count,
    documentBytes: count,
  }),
  maintenance: z.object({
    lastRunAt: date.nullable(),
    complete: z.boolean().nullable(),
    lastCompleteAt: date.nullable(),
    unknownFiles: count.nullable(),
  }),
  providers: z
    .array(
      z.object({
        provider: z.enum(['crossref', 'openalex', 'europe-pmc', 'searxng']),
        enabled: z.boolean(),
        status: z
          .enum([
            'complete',
            'partial',
            'unresolved',
            'limited',
            'unavailable',
            'timed-out',
          ])
          .nullable(),
        observedAt: date.nullable(),
      }),
    )
    .max(4),
  audit: z
    .array(
      z.object({
        action: z.enum(['GRANTED', 'REVOKED']),
        createdAt: date,
      }),
    )
    .max(20),
})
