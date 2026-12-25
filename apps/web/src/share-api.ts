import { z } from 'zod'
import { reportOverview } from './analysis-api'
import { secretCode } from './account-api'

const share = z.object({
  id: z.uuid(),
  createdAt: z.iso.datetime(),
  expiresAt: z.iso.datetime(),
})
export const shareList = z.object({ shares: z.array(share).max(10) })
export const newShare = z.object({ share, token: secretCode })
export const sharedReport = z.object({
  expiresAt: z.iso.datetime(),
  summary: z.object({
    createdAt: z.iso.datetime(),
    status: z.enum(['COMPLETE', 'PARTIAL']),
    score: reportOverview.shape.score,
    coverage: reportOverview.shape.coverage.pick({
      requestedSources: true,
      comparedSources: true,
      completeSources: true,
    }),
    filters: reportOverview.shape.settings
      .omit({ excludedSourceIds: true })
      .extend({
        excludedSources: z.number().int().nonnegative(),
      }),
  }),
})
export type SharedReport = z.infer<typeof sharedReport>
