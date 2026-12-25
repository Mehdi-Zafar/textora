import type { SavedReport } from './local-analysis.js'
import { prepareSimilarity, type ScoreFilters } from './similarity-score.js'

export function reportMatch(
  source: SavedReport['sources'][number],
  index: number,
) {
  const exact = source.exact?.matches ?? []
  return exact[index] ?? source.nearExact?.matches[index - exact.length]
}

export function validSourceExclusions(
  report: SavedReport,
  filters: ScoreFilters,
) {
  const selected = new Set(report.sources.map(({ sourceId }) => sourceId))
  return filters.excludedSourceIds.every((id) => selected.has(id))
}

export function reportView(
  jobId: string,
  report: SavedReport,
  filters: ScoreFilters,
) {
  const view = prepareSimilarity(report.scoreText, filters)
  const sources = report.sources.map((source) => {
    const { sourceId, provenance, reference, coverage, external } = source
    const score = view.score([source])
    return {
      sourceId,
      provenance,
      reference,
      external,
      coverage,
      excluded: filters.excludedSourceIds.includes(sourceId),
      matchedWords: score.status === 'available' ? score.matchedWords : null,
      matches: Array.from(
        view.matches(source),
        ({ type, matchIndex, runs, first }) => ({
          type,
          matchIndex,
          submitted: reportMatch(source, matchIndex)!.submitted,
          highlights: runs.map(view.originalRange),
          focusStart: report.scoreText.wordRanges[first]![0],
        }),
      ),
    }
  })
  return {
    jobId,
    documentId: report.documentId,
    versionId: report.versionId,
    filters,
    score: view.score(report.sources),
    excludedRanges: view.excludedRanges(),
    sources,
  }
}
