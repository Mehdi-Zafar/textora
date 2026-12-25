import { z } from 'zod'

const offset = z.number().int().min(0).max(2_000_000)
const wordCount = z.number().int().min(0).max(50_000)
const minimumWordsPerMatch = 5
const range = z.tuple([offset, offset]).refine(([start, end]) => start < end)
const passage = z.object({
  submitted: range,
  source: range,
  submittedWordStart: wordCount,
  sourceWordStart: wordCount,
})
const comparison = z.object({
  submittedWordCount: wordCount,
  sourceWordCount: wordCount,
  outputTruncated: z.boolean(),
})
const exactResult = comparison.extend({
  profile: z.literal('exact-alignment-v2'),
  minimumWordsPerMatch: z.literal(minimumWordsPerMatch),
  matches: z
    .array(passage.extend({ wordCount: wordCount.min(minimumWordsPerMatch) }))
    .max(1000),
})

const nearPassageWordCount = wordCount.min(6).max(64)
function alignmentFits(
  passage: [number, number],
  ranges: ([number, number] | null)[],
) {
  let end = passage[0]
  for (const range of ranges) {
    if (!range) continue
    if (range[0] < end) return false
    end = range[1]
  }
  return end === passage[1] && ranges[0]?.[0] === passage[0]
}

const nearMatch = passage
  .extend({
    submittedWordCount: nearPassageWordCount,
    sourceWordCount: nearPassageWordCount,
    matchingWordCount: wordCount.min(5).max(64),
    editDistance: wordCount.min(1).max(6),
    alignment: z
      .array(
        z.object({
          operation: z.enum(['equal', 'substitution', 'insertion', 'deletion']),
          wordCount: wordCount.min(1).max(64),
        }),
      )
      .min(3)
      .max(13),
    alignmentRanges: z
      .array(
        z.object({ submitted: range.nullable(), source: range.nullable() }),
      )
      .min(3)
      .max(13)
      .optional(),
  })
  .refine((match) => {
    let submitted = 0
    let source = 0
    let equal = 0
    let edits = 0
    for (const { operation, wordCount } of match.alignment) {
      if (operation !== 'deletion') submitted += wordCount
      if (operation !== 'insertion') source += wordCount
      if (operation === 'equal') equal += wordCount
      else edits += wordCount
    }
    const ranges = match.alignmentRanges
    if (
      ranges &&
      (ranges.length !== match.alignment.length ||
        !alignmentFits(
          match.submitted,
          ranges.map((step) => step.submitted),
        ) ||
        !alignmentFits(
          match.source,
          ranges.map((step) => step.source),
        ) ||
        ranges.some((step, index) => {
          const operation = match.alignment[index]?.operation
          return (
            (step.submitted === null) !== (operation === 'deletion') ||
            (step.source === null) !== (operation === 'insertion')
          )
        }))
    )
      return false
    return (
      match.alignment[0]?.operation === 'equal' &&
      match.alignment.at(-1)?.operation === 'equal' &&
      submitted === match.submittedWordCount &&
      source === match.sourceWordCount &&
      equal === match.matchingWordCount &&
      edits === match.editDistance &&
      3 * edits <= equal
    )
  })
const nearExactResult = comparison.extend({
  profile: z.literal('near-exact-alignment-v1'),
  candidateSearchTruncated: z.boolean(),
  matches: z.array(nearMatch).max(128),
})

export type ExactComparison = z.infer<typeof exactResult>
export type NearExactComparison = z.infer<typeof nearExactResult>
export type ComparisonClient = ReturnType<typeof comparisonClient>
export class ComparisonUnavailable extends Error {}

export function comparisonClient(origin: string, token: string) {
  async function compare<Result>(
    mode: 'exact' | 'near-exact' | 'word-ranges',
    schema: z.ZodType<Result>,
    payload: { submittedText: string; sourceText: string } | { text: string },
    maxBytes = 256 * 1024,
  ): Promise<Result | 'limit'> {
    try {
      const response = await fetch(`${origin}/v1/${mode}`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Authorization: `Bearer ${token}`,
        },
        body: JSON.stringify(payload),
        signal: AbortSignal.timeout(20_000),
        redirect: 'error',
      })
      if (!response.ok || !response.body) {
        await response.body?.cancel()
        if (response.status === 413) return 'limit'
        throw new ComparisonUnavailable()
      }
      const chunks = []
      let length = 0
      for await (const chunk of response.body) {
        length += chunk.byteLength
        if (length > maxBytes) throw new ComparisonUnavailable()
        chunks.push(chunk)
      }
      return schema.parse(JSON.parse(Buffer.concat(chunks).toString('utf8')))
    } catch {
      throw new ComparisonUnavailable()
    }
  }
  return {
    exact: (submittedText: string, sourceText: string) =>
      compare('exact', exactResult, { submittedText, sourceText }),
    nearExact: (submittedText: string, sourceText: string) =>
      compare('near-exact', nearExactResult, { submittedText, sourceText }),
    wordRanges: (text: string) =>
      compare(
        'word-ranges',
        z.object({ wordRanges: z.array(range).max(50_000) }),
        { text },
        1024 * 1024,
      ),
  }
}
