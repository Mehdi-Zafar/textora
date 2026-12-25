import { z } from 'zod'

const matchType = z.enum(['exact', 'near-exact'])
export const comparisonSourceId = z
  .uuidv4()
  .transform((value) => value.toLowerCase())
export const scoreFilters = z.strictObject({
  excludedSourceIds: z.array(comparisonSourceId).max(20).default([]),
  matchTypes: z.array(matchType).max(2).default(['exact', 'near-exact']),
  minimumMatchWords: z.number().int().min(5).max(50_000).default(5),
  excludeQuotations: z.boolean().default(false),
  excludeBibliography: z.boolean().default(false),
})
export type ScoreFilters = z.infer<typeof scoreFilters>
export type TextRange = [number, number]
export type ScoreText = {
  wordRanges: TextRange[]
  quotations: TextRange[]
  bibliography: TextRange | null
}
type ExactMatch = { submittedWordStart: number; wordCount: number }
type NearMatch = {
  submittedWordStart: number
  submittedWordCount: number
  sourceWordCount: number
  alignment: {
    operation: 'equal' | 'substitution' | 'insertion' | 'deletion'
    wordCount: number
  }[]
}
type ScoreSource = {
  sourceId: string
  exact: { matches: ExactMatch[]; sourceWordCount?: number } | null
  nearExact: {
    matches: NearMatch[]
    sourceWordCount?: number
    candidateSearchTruncated?: boolean
  } | null
}

function boundary(length: number, before: (index: number) => boolean) {
  let left = 0
  let right = length
  while (left < right) {
    const middle = Math.floor((left + right) / 2)
    if (before(middle)) left = middle + 1
    else right = middle
  }
  return left
}

export function prepareSimilarity(text: ScoreText, filters: ScoreFilters) {
  const totalWords = text.wordRanges.length
  const excluded = new Int32Array(totalWords + 1)
  const excludeRange = ([start, end]: TextRange) => {
    const first = boundary(totalWords, (i) => text.wordRanges[i]![1] <= start)
    const last = boundary(totalWords, (i) => text.wordRanges[i]![0] < end)
    excluded[first]!++
    excluded[last]!--
  }
  if (filters.excludeQuotations) text.quotations.forEach(excludeRange)
  if (filters.excludeBibliography && text.bibliography)
    excludeRange(text.bibliography)

  const nextEligible = new Int32Array(totalWords + 1)
  nextEligible[totalWords] = totalWords
  let eligibleWords = 0
  let excludedDepth = 0
  for (let i = totalWords - 1; i >= 0; i--) {
    excludedDepth -= excluded[i + 1]!
    if (!excludedDepth) eligibleWords++
    nextEligible[i] = excludedDepth ? nextEligible[i + 1]! : i
  }

  const includedTypes = new Set(filters.matchTypes)
  const excludedSources = new Set(filters.excludedSourceIds)
  function comparable(source: ScoreSource) {
    const exactComparable = source.exact && source.exact.sourceWordCount !== 0
    const nearComparable =
      source.nearExact &&
      source.nearExact.sourceWordCount !== 0 &&
      (!source.nearExact.candidateSearchTruncated ||
        source.nearExact.matches.length > 0)
    return (
      (includedTypes.has('exact') && exactComparable) ||
      (includedTypes.has('near-exact') && nearComparable) ||
      (!includedTypes.size && (exactComparable || nearComparable))
    )
  }

  function* matches(source: ScoreSource) {
    if (excludedSources.has(source.sourceId)) return
    const exact = source.exact?.matches ?? []
    if (includedTypes.has('exact')) {
      for (const [matchIndex, match] of exact.entries()) {
        if (match.wordCount < filters.minimumMatchWords) continue
        const start = match.submittedWordStart
        const end = start + match.wordCount
        const first = nextEligible[start]!
        if (first < end)
          yield {
            type: 'exact' as const,
            matchIndex,
            runs: [[start, end] satisfies TextRange],
            first,
          }
      }
    }
    if (includedTypes.has('near-exact')) {
      for (const [index, match] of (
        source.nearExact?.matches ?? []
      ).entries()) {
        if (
          Math.min(match.submittedWordCount, match.sourceWordCount) <
          filters.minimumMatchWords
        )
          continue
        const runs: TextRange[] = []
        let start = match.submittedWordStart
        for (const { operation, wordCount } of match.alignment) {
          if (operation === 'deletion') continue
          const end = start + wordCount
          if (operation !== 'insertion' && nextEligible[start]! < end) {
            const previous = runs.at(-1)
            if (previous?.[1] === start) previous[1] = end
            else runs.push([start, end])
          }
          start = end
        }
        const firstRun = runs[0]
        if (firstRun)
          yield {
            type: 'near-exact' as const,
            matchIndex: exact.length + index,
            runs,
            first: nextEligible[firstRun[0]]!,
          }
      }
    }
  }

  function score(sources: readonly ScoreSource[]) {
    const exact = new Int32Array(totalWords + 1)
    const near = new Int32Array(totalWords + 1)
    let comparableSources = 0
    for (const source of sources) {
      if (excludedSources.has(source.sourceId)) continue
      if (comparable(source)) comparableSources++
      for (const { type, runs } of matches(source)) {
        const counts = type === 'exact' ? exact : near
        for (const [start, end] of runs) {
          counts[start]!++
          counts[end]!--
        }
      }
    }
    let exactWords = 0
    let nearExactWords = 0
    let exactDepth = 0
    let nearDepth = 0
    for (let i = 0; i < totalWords; i++) {
      exactDepth += exact[i]!
      nearDepth += near[i]!
      if (nextEligible[i] !== i) continue
      if (exactDepth) exactWords++
      else if (nearDepth) nearExactWords++
    }
    const matchedWords = exactWords + nearExactWords
    const status = !eligibleWords
      ? 'no-eligible-words'
      : !comparableSources
        ? 'no-coverage'
        : 'available'
    return {
      profile: 'lexical-score-v1' as const,
      status,
      totalWords,
      eligibleWords,
      comparableSources,
      exactWords,
      nearExactWords,
      matchedWords,
      percentage:
        status === 'available' ? (matchedWords * 100) / eligibleWords : null,
    }
  }

  function originalRange([start, end]: TextRange): TextRange {
    return [text.wordRanges[start]![0], text.wordRanges[end - 1]![1]]
  }

  function excludedRanges() {
    const ranges: TextRange[] = []
    for (let i = 0; i < totalWords;) {
      const next = nextEligible[i]!
      if (i < next) ranges.push(originalRange([i, next]))
      i = next + 1
    }
    return ranges
  }

  return { score, matches, originalRange, excludedRanges }
}

export function calculateSimilarity(
  text: ScoreText,
  sources: readonly ScoreSource[],
  filters: ScoreFilters,
) {
  return prepareSimilarity(text, filters).score(sources)
}
