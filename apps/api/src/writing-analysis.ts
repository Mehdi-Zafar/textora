import { z } from 'zod'
import { validateRange } from './comparison-evidence.js'

const count = z.number().int().min(0).max(100_000)
const measure = z.number().finite()
const offset = z.number().int().min(0).max(2_000_000)
const metrics = z.object({
  words: count,
  sentences: count,
  paragraphs: count,
  syllables: z.number().int().min(0).max(2_000_000),
  uniqueWords: count,
  averageWordsPerSentence: measure.nonnegative(),
  averageWordsPerParagraph: measure.nonnegative(),
  longestSentenceWords: count,
  fleschReadingEase: measure,
  fleschKincaidGrade: measure,
  repeatedWords: z
    .array(z.object({ word: z.string().min(1).max(160), count: count.min(2) }))
    .max(10),
})

export const writingAnalysis = z
  .object({
    metricsProfile: z.literal('writing-metrics-v1'),
    feedbackProfile: z.literal('english-feedback-v1'),
    status: z.enum(['available', 'empty', 'unsupported-language']),
    metrics: metrics.nullable(),
    suggestions: z
      .array(
        z.object({
          category: z.enum(['grammar', 'spelling']),
          rule: z.enum([
            'repeated-word',
            'modal-have',
            'subject-verb-agreement',
            'dictionary-spelling',
          ]),
          range: z.tuple([offset, offset]),
          replacement: z.string().min(1).max(80),
          message: z.string().min(1).max(160),
        }),
      )
      .max(200),
    truncated: z.boolean(),
  })
  .refine((data) =>
    data.status === 'available'
      ? data.metrics !== null
      : data.metrics === null && !data.suggestions.length && !data.truncated,
  )

export function readWritingAnalysis(value: unknown, text: string) {
  const data = writingAnalysis.safeParse(value).data
  if (!data) return
  try {
    for (const suggestion of data.suggestions)
      validateRange(text, suggestion.range)
    return data
  } catch {
    return undefined
  }
}
