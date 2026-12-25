import { z } from 'zod'

const count = z.number().int().nonnegative()
const side = z.object({
  versionId: z.uuid(),
  number: count.positive(),
  report: z
    .object({
      jobId: z.uuid(),
      status: z.enum(['complete', 'partial']),
      createdAt: z.iso.datetime(),
      similarityPercentage: z.number().min(0).max(100).nullable(),
      coverage: z
        .object({ comparedSources: count, requestedSources: count })
        .nullable(),
      settings: z
        .object({
          minimumMatchWords: z.number().int().min(5).max(50_000),
          matchTypes: z.array(z.enum(['exact', 'near-exact'])).max(2),
          excludeQuotations: z.boolean(),
          excludeBibliography: z.boolean(),
          excludedSourceCount: count.max(20),
        })
        .nullable(),
    })
    .nullable(),
})

export const versionComparison = z.object({
  before: side,
  after: side,
  text: z.object({
    status: z.enum(['different', 'identical', 'unavailable']),
    truncated: z.boolean(),
    changes: z
      .array(
        z.object({
          kind: z.enum(['added', 'removed', 'unchanged']),
          text: z.string().min(1).max(12_000),
        }),
      )
      .max(400),
  }),
})
export type VersionComparison = z.infer<typeof versionComparison>
