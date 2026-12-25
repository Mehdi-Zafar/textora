import { excerpt } from './comparison-evidence.js'
import type { SavedReport } from './local-analysis.js'
import { reportMatch, reportView } from './report-view.js'
import type { ScoreFilters, TextRange } from './similarity-score.js'

const excerptLimit = 240
const samplesPerType = 2
const types = ['exact', 'near-exact'] as const
export const exportMediaTypes = {
  pdf: 'application/pdf',
  json: 'application/json',
  csv: 'text/csv',
  html: 'text/html',
  print: 'text/html',
} as const

type View = ReturnType<typeof reportView>
type Match = View['sources'][number]['matches'][number]
type SavedMatch = NonNullable<ReturnType<typeof reportMatch>>

export function eligibleExcerpt(
  match: Match,
  excluded: TextRange[],
  saved: SavedMatch,
  original?: string,
) {
  const start = match.focusStart
  const run = match.highlights.find(([a, b]) => a <= start && start < b)!
  const nextExcluded = excluded.find(([a]) => a > start)
  const requestedEnd = Math.min(run[1], nextExcluded?.[0] ?? run[1])
  const [savedStart, savedEnd] = saved.submitted
  const trustworthy = original?.startsWith(
    saved.submittedEvidence.text,
    savedStart,
  )
  const available = trustworthy ? original! : saved.submittedEvidence.text
  const base = trustworthy ? 0 : savedStart
  const end = Math.min(requestedEnd, base + available.length)
  if (start >= end) return null
  const picked = excerpt(available, [start - base, end - base], excerptLimit)
  return `${start > savedStart ? '…' : ''}${picked.text}${picked.truncated || end < savedEnd ? '…' : ''}`
}

export function exportSourceExcerpt(
  source: Pick<View['sources'][number], 'provenance' | 'external'>,
  saved: SavedMatch,
) {
  const { provenance, external } = source
  if (!provenance) return null
  if (
    (external || provenance.origin === 'EXTERNAL') &&
    (!external ||
      !/^https:\/\/creativecommons\.org\/(?:licenses\/by\/(?:2\.0|2\.5|3\.0|4\.0)|publicdomain\/zero\/1\.0)\/$/u.test(
        provenance.license ?? '',
      ))
  )
    return null
  return `${saved.sourceEvidence.text}${saved.sourceEvidence.truncated ? '…' : ''}`
}

export type ReportExportInput = {
  jobId: string
  report: SavedReport
  filters: ScoreFilters
  createdAt: Date
  versionNumber: number
  status: 'COMPLETE' | 'PARTIAL'
  submittedText?: string
}

export function reportExportData(input: ReportExportInput) {
  const {
    jobId,
    report,
    filters,
    createdAt,
    versionNumber,
    status,
    submittedText,
  } = input
  const view = reportView(jobId, report, filters)
  return {
    profile: 'textora-report-export-v1',
    jobId,
    documentId: report.documentId,
    versionId: report.versionId,
    versionNumber,
    title: report.submittedTitle ?? `Document ${report.documentId}`,
    createdAt: createdAt.toISOString(),
    status,
    submittedFileSha256: report.submittedFileSha256,
    algorithms: { extraction: report.extractionProfile, ...report.algorithms },
    filters,
    score: view.score,
    coverage: report.coverage,
    connected: report.connected && {
      providers: report.connected.providers.map(
        ({ provider, status, requests, candidates }) => ({
          provider,
          status,
          requests,
          candidates,
        }),
      ),
      comparedSources: report.connected.comparedSources,
    },
    sources: view.sources.map((source, index) => ({
      sourceId: source.sourceId,
      title: source.provenance?.title ?? `Source ${index + 1}`,
      origin: source.provenance?.origin ?? null,
      license: source.provenance?.license ?? null,
      attribution: source.external && {
        url: source.external.url,
        authors: source.external.authors,
        retrievedAt: source.external.retrievedAt,
      },
      coverage: source.coverage,
      excluded: source.excluded,
      matchedWords: source.matchedWords,
      eligibleMatches: source.matches.length,
      samples: types.flatMap((mode) =>
        source.matches
          .filter((match) => match.type === mode)
          .slice(0, samplesPerType)
          .map((match) => {
            const saved = reportMatch(report.sources[index]!, match.matchIndex)!
            return {
              type: match.type,
              matchNumber: match.matchIndex + 1,
              submittedRange: saved.submitted,
              sourceRange: saved.source,
              submittedExcerpt: eligibleExcerpt(
                match,
                view.excludedRanges,
                saved,
                submittedText,
              ),
              sourceExcerpt: exportSourceExcerpt(source, saved),
            }
          }),
      ),
    })),
  }
}

function csvCell(value: string | number | boolean | null | undefined) {
  if (value == null) return '""'
  const cell = String(value)
  // Quoting alone does not prevent spreadsheet formula interpretation.
  const safe =
    typeof value === 'string' &&
    /^[\s\p{Cc}\p{Cf}]*[=+\-@＝＋－＠]|^[\t\r\n]/u.test(cell)
      ? `'${cell}`
      : cell
  return `"${safe.replaceAll('"', '""')}"`
}

function htmlText(value: string | number | boolean | null | undefined) {
  return String(value ?? 'Unavailable')
    .replaceAll('&', '&amp;')
    .replaceAll('<', '&lt;')
    .replaceAll('>', '&gt;')
    .replaceAll('"', '&quot;')
    .replaceAll("'", '&#39;')
}

function reportRows(data: ReturnType<typeof reportExportData>) {
  return [
    ['Report', data.jobId],
    ['Document', data.title],
    ['Document version', data.versionNumber],
    ['Saved at', data.createdAt],
    ['Analysis status', data.status],
    ['File SHA-256', data.submittedFileSha256],
    ['Extraction profile', data.algorithms.extraction],
    ['Exact comparison profile', data.algorithms.exact],
    ['Near-exact comparison profile', data.algorithms.nearExact],
    ['Score profile', data.score.profile],
    ['Score status', data.score.status],
    ['Verified similarity (%)', data.score.percentage],
    ['Total words', data.score.totalWords],
    ['Eligible words', data.score.eligibleWords],
    ['Matched words', data.score.matchedWords],
    ['Exact words', data.score.exactWords],
    ['Near-exact words', data.score.nearExactWords],
    ['Match types', data.filters.matchTypes.join(', ') || 'None'],
    ['Minimum match words', data.filters.minimumMatchWords],
    ['Exclude quotations', data.filters.excludeQuotations],
    ['Exclude bibliography', data.filters.excludeBibliography],
    ['Selected sources', data.coverage.requestedSources],
    ['Compared sources', data.coverage.comparedSources],
    ['Fully compared sources', data.coverage.completeSources],
    ['Comparable sources under filters', data.score.comparableSources],
    ...(data.connected?.providers.map(
      (provider) =>
        [
          provider.provider,
          `${provider.status}, ${provider.requests} requests, ${provider.candidates} candidates`,
        ] as const,
    ) ?? []),
  ] as const
}

type ExportSource = ReturnType<typeof reportExportData>['sources'][number]
function sourceRows(source: ExportSource) {
  return [
    ['Source ID', source.sourceId],
    ['Origin', source.origin],
    ['Recorded license', source.license],
    ['Article URL', source.attribution?.url],
    ['Article authors', source.attribution?.authors.join(', ')],
    ['Retrieved at', source.attribution?.retrievedAt],
    ['Exact coverage', source.coverage.exact],
    ['Near-exact coverage', source.coverage.nearExact],
    ['Excluded by filters', source.excluded],
    ['Matched words', source.matchedWords],
    ['Eligible matches', source.eligibleMatches],
    ['Sampled matches', source.samples.length],
  ] as const
}

function matchRows(match: ExportSource['samples'][number]) {
  return [
    ['Match type', match.type],
    ['Submitted UTF-16 range', `[${match.submittedRange.join(', ')})`],
    ['Source UTF-16 range', `[${match.sourceRange.join(', ')})`],
    ['Eligible submitted excerpt', match.submittedExcerpt],
    ['Original source excerpt', match.sourceExcerpt],
  ] as const
}

export function renderReportExport(
  format: Exclude<keyof typeof exportMediaTypes, 'pdf'>,
  input: ReportExportInput,
) {
  const data = reportExportData(input)
  if (format === 'json') return JSON.stringify(data)
  if (format === 'csv') {
    const rows = [
      ['Section', 'Source', 'Match', 'Field', 'Value'],
      ...reportRows(data).map(([label, value]) => [
        'Report',
        '',
        '',
        label,
        value,
      ]),
      ...data.sources.flatMap((source) => [
        ...sourceRows(source).map(([label, value]) => [
          'Source',
          source.title,
          '',
          label,
          value,
        ]),
        ...source.samples.flatMap((match) =>
          matchRows(match).map(([label, value]) => [
            'Evidence',
            source.title,
            match.matchNumber,
            label,
            value,
          ]),
        ),
      ]),
    ]
    return rows.map((row) => row.map(csvCell).join(',')).join('\r\n') + '\r\n'
  }

  const details = (
    rows: ReadonlyArray<
      readonly [string, string | number | boolean | null | undefined]
    >,
  ) =>
    `<dl>${rows.map(([label, value]) => `<dt>${htmlText(label)}</dt><dd>${htmlText(value)}</dd>`).join('')}</dl>`
  const print =
    'body{color:#000;background:#fff}h2,h3,h4{break-after:avoid}article{break-inside:avoid}dt{color:#000}'
  return `<!doctype html>
<html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
<meta http-equiv="Content-Security-Policy" content="default-src 'none'; style-src 'unsafe-inline'; base-uri 'none'; form-action 'none'">
<meta name="referrer" content="no-referrer"><title>Textora similarity report</title>
<style>body{font:1rem/1.5 system-ui;margin:2rem auto;padding:0 1rem;max-width:54rem;overflow-wrap:anywhere}dd{margin:0 0 .5rem;white-space:pre-wrap}dt{font-weight:600}article{border-top:1px solid #777}@media print{${print}body{margin:0;max-width:none}}${format === 'print' ? print : ''}</style></head>
<body><main><h1>Similarity report</h1>${details(reportRows(data))}
<h2>Sources and evidence</h2><p>Up to two excerpts per match type per source. Source contributions can overlap.</p>
${data.sources
  .map(
    (
      source,
    ) => `<section><h3>${htmlText(source.title)}</h3>${details(sourceRows(source))}
${source.samples.map((match) => `<article><h4>Match ${match.matchNumber}</h4>${details(matchRows(match))}</article>`).join('')}</section>`,
  )
  .join('')}
</main></body></html>`
}
