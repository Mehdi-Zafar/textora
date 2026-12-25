import { z } from 'zod'

export const savedScoreSummary = z.object({
  profile: z.literal('lexical-score-v1'),
  status: z.literal('available'),
  percentage: z.number().min(0).max(100),
})

export const savedSourceCoverage = z
  .object({
    comparedSources: z.number().int().nonnegative(),
    requestedSources: z.number().int().nonnegative(),
  })
  .refine(
    ({ comparedSources, requestedSources }) =>
      comparedSources <= requestedSources,
  )
