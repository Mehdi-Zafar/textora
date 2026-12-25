import { z } from 'zod'

const index = z.number().int().min(0).max(4)
export const batchUploadResult = z.object({
  items: z
    .array(
      z.discriminatedUnion('status', [
        z.object({ index, status: z.literal('saved'), documentId: z.uuid() }),
        z.object({
          index,
          status: z.literal('duplicate'),
          documentId: z.uuid(),
        }),
        z.object({
          index,
          status: z.literal('rejected'),
          reason: z.literal([400, 409, 413, 415, 422, 503]),
        }),
      ]),
    )
    .min(1)
    .max(5),
})
export type UploadOutcome = z.infer<typeof batchUploadResult>['items'][number]
