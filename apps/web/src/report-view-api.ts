import { z } from 'zod'
import { reportOverview } from './analysis-api'
import type { ApiClient } from './api'

const offset = z.number().int().min(0).max(2_000_000)
const range = z.tuple([offset, offset])
export const reportRange = range.refine(([start, end]) => start < end)
export type ReportPassage = {
  range: z.infer<typeof reportRange>
  label: string
}
export type ReportReviewProps = {
  api: ApiClient
  ownerId: string
  jobId: string
  documentId: string
  versionId: string
  text: string
  onLocate: (passage: ReportPassage) => void
}
const readerMatch = z.object({
  type: z.enum(['exact', 'near-exact']),
  submitted: range,
})
export type ReaderMatch = z.infer<typeof readerMatch>
const coverageOutcome = z.enum([
  'complete',
  'truncated',
  'input-limit',
  'unavailable',
])
const count = z.number().int().nonnegative()
const reportSource = z.object({
  sourceId: z.uuid(),
  provenance: z
    .object({
      title: z.string(),
      origin: z.enum([
        'LOCAL_FILE',
        'PASTED_TEXT',
        'DOCUMENT_VERSION',
        'EXTERNAL',
      ]),
      license: z.string().nullable(),
    })
    .nullable(),
  reference: z.object({ versionNumber: count }).optional(),
  external: z
    .object({
      url: z
        .url()
        .refine((url) => new URL(url).origin === 'https://europepmc.org'),
      authors: z.array(z.string()).max(50),
      retrievedAt: z.iso.datetime(),
    })
    .optional(),
  coverage: z.object({ exact: coverageOutcome, nearExact: coverageOutcome }),
  excluded: z.boolean(),
  matchedWords: count.nullable(),
  matches: z.array(readerMatch).max(1128),
})
export type ReportSource = z.infer<typeof reportSource>
const viewMatch = readerMatch.extend({
  matchIndex: z.number().int().min(0).max(1127),
  highlights: z.array(range).min(1).max(7),
  focusStart: offset,
})
export type ViewMatch = z.infer<typeof viewMatch>
const source = reportSource.extend({ matches: z.array(viewMatch).max(1128) })
export type ViewSource = z.infer<typeof source>
export const reportView = reportOverview
  .pick({ jobId: true, documentId: true, versionId: true, score: true })
  .extend({
    filters: reportOverview.shape.settings,
    excludedRanges: z.array(range).max(50_000),
    sources: z.array(source).max(20),
  })
export type ReportView = z.infer<typeof reportView>
