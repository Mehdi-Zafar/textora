import { z } from 'zod'
import { jobState, type AnalysisSelection } from './analysis-api'

const batchId = z.uuid()
export const batchAccepted = z.object({ batchId })
export const recentBatches = z.object({
  batches: z
    .array(
      z.object({
        batchId,
        createdAt: z.iso.datetime(),
        itemCount: z.number().int().min(1).max(5),
      }),
    )
    .max(10),
})
const index = z.number().int().min(0).max(4)
export const analysisBatch = z.object({
  batchId,
  createdAt: z.iso.datetime(),
  items: z
    .array(
      z.discriminatedUnion('status', [
        z.object({
          index,
          status: z.literal('job'),
          jobId: z.uuid(),
          title: z.string(),
          state: jobState,
        }),
        z.object({
          index,
          status: z.literal('rejected'),
          reason: z.literal([404, 409, 422, 429]),
        }),
        z.object({ index, status: z.literal('unavailable') }),
      ]),
    )
    .min(1)
    .max(5),
})
export type BatchSelection = {
  batchId: string
  documents: Pick<AnalysisSelection, 'documentId' | 'versionId'>[]
  sourceIds: string[]
  referenceVersionIds: string[]
}
