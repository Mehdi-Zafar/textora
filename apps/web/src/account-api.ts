import { z } from 'zod'

export const accountSettings = z.object({
  displayName: z.string().nullable(),
  analysisNotifications: z.boolean(),
  recoveryConfigured: z.boolean(),
})
const allowance = z.object({
  used: z.number().int().nonnegative(),
  limit: z.number().int().positive(),
})
export const accountUsage = z.object({
  storageBytes: allowance,
  documents: allowance,
  sources: allowance,
  activeAnalyses: allowance,
  analysisRetentionDays: z.number().int().positive().nullable(),
})
export const secretCode = z.string().regex(/^[A-Za-z0-9_-]{43}$/u)
export const recoveryResponse = z.object({ code: secretCode })
export const notifications = z.object({
  through: z.iso.datetime(),
  notifications: z
    .array(
      z.object({
        jobId: z.uuid(),
        state: z.enum(['COMPLETE', 'PARTIAL', 'FAILED', 'CANCELED']),
        updatedAt: z.iso.datetime(),
        unread: z.boolean(),
      }),
    )
    .max(20),
})
