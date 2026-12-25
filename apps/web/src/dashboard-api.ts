import { z } from 'zod'

const count = z.number().int().nonnegative()
const itemTitle = z.string().min(1).max(255)
export const dashboard = z.object({
  ownerId: z.uuid(),
  counts: z.object({
    documents: count,
    analyses: count,
    activeAnalyses: count,
    reports: count,
  }),
  reports: z
    .array(
      z.object({
        jobId: z.uuid(),
        title: itemTitle,
        versionNumber: count.positive(),
        status: z.enum(['complete', 'partial']),
        createdAt: z.iso.datetime(),
        similarityPercentage: z.number().min(0).max(100).nullable(),
        coverage: z
          .object({ comparedSources: count, requestedSources: count })
          .nullable(),
      }),
    )
    .max(5),
  activity: z
    .array(
      z.object({
        kind: z.enum(['document-added', 'analysis-queued', 'report-saved']),
        id: z.uuid(),
        title: itemTitle,
        at: z.iso.datetime(),
      }),
    )
    .max(8),
})
