import { z } from 'zod'
import { reportRange } from './report-view-api'

const count = z.number().int().nonnegative()
export const writingReport = z.object({
  jobId: z.uuid(),
  documentId: z.uuid(),
  versionId: z.uuid(),
  status: z.enum(['available', 'empty', 'unsupported-language', 'unavailable']),
  metrics: z
    .object({
      words: count,
      sentences: count,
      paragraphs: count,
      uniqueWords: count,
      averageWordsPerSentence: z.number(),
      averageWordsPerParagraph: z.number(),
      longestSentenceWords: count,
      fleschReadingEase: z.number(),
      fleschKincaidGrade: z.number(),
      repeatedWords: z.array(z.object({ word: z.string(), count })).max(10),
    })
    .nullable(),
  suggestions: z
    .array(
      z.object({
        category: z.enum(['grammar', 'spelling']),
        rule: z.string(),
        range: reportRange,
        replacement: z.string(),
        message: z.string(),
      }),
    )
    .max(200),
  truncated: z.boolean(),
})
export type WritingSuggestion = z.infer<
  typeof writingReport
>['suggestions'][number]
