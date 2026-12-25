import { z } from 'zod'
import { reportRange } from './report-view-api'

const count = z.number().int().nonnegative().max(2_000_000)
export const aiAssessmentReport = z.object({
  jobId: z.uuid(),
  documentId: z.uuid(),
  versionId: z.uuid(),
  model: z.string().min(1).max(80),
  revision: z.string().regex(/^[a-f\d]{40}$/u),
  profile: z.literal('english-passages-v1'),
  status: z.enum(['available', 'uncertain', 'unsupported', 'unavailable']),
  reason: z
    .enum([
      'independent-evaluation-pending',
      'service-unavailable',
      'unsupported-format',
      'no-eligible-passage',
    ])
    .nullable(),
  coverage: z
    .object({
      totalUtf16: count,
      reviewedUtf16: count,
      scoredUtf16: count,
      truncated: z.boolean(),
    })
    .nullable(),
  passages: z
    .array(
      z.object({
        range: reportRange,
        tokenCount: count.max(512).nullable(),
        reason: z
          .enum([
            'short-text',
            'unsupported-language',
            'damaged-text',
            'input-limit',
          ])
          .nullable(),
        state: z.enum(['low', 'elevated', 'uncertain', 'unsupported']),
      }),
    )
    .max(12),
})
