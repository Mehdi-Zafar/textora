import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import test from 'node:test'
import { reportExportData, renderReportExport } from '../dist/report-export.js'
import { scoreFilters } from '../dist/similarity-score.js'

test('report exports respect filters, preserve Unicode offsets and escape document content', () => {
  const sourceId = randomUUID()
  const phrase = 'North winds carry rain across the bay'
  const text = `📚 ${phrase}`
  const wordRanges = [...text.matchAll(/\p{L}+/gu)].map(
    ({ index, 0: word }) => [index, index + word.length],
  )
  const filters = scoreFilters.parse({})
  const input = {
    jobId: randomUUID(),
    createdAt: new Date('2026-12-21T09:00:00Z'),
    versionNumber: 2,
    status: 'PARTIAL',
    submittedText: text,
    filters,
    report: {
      documentId: randomUUID(),
      versionId: randomUUID(),
      submittedTitle: '=SUM(1,2) <em>"Field report"</em>',
      submittedFileSha256: 'a'.repeat(64),
      extractionProfile: 'test-extraction',
      algorithms: {
        exact: 'exact-alignment-v2',
        nearExact: 'near-exact-alignment-v1',
      },
      scoreText: { wordRanges, quotations: [], bibliography: null },
      coverage: { requestedSources: 1, comparedSources: 1, completeSources: 0 },
      sources: [
        {
          sourceId,
          coverage: { exact: 'complete', nearExact: 'unavailable' },
          provenance: { title: '@Source', origin: 'EXTERNAL', license: null },
          external: {
            url: 'https://europepmc.org/articles/PMC123',
            authors: ['Author'],
            retrievedAt: '2026-12-20T00:00:00Z',
          },
          exact: {
            sourceWordCount: wordRanges.length,
            matches: [
              {
                wordCount: wordRanges.length,
                submittedWordStart: 0,
                submitted: [3, text.length],
                source: [0, phrase.length],
                submittedEvidence: { text: phrase, truncated: false },
                sourceEvidence: {
                  text: 'source rights absent',
                  truncated: false,
                },
              },
            ],
          },
          nearExact: null,
        },
      ],
    },
  }
  const report = reportExportData(input)
  assert.equal(report.score.percentage, 100)
  assert.deepEqual(report.sources[0].samples[0].submittedRange, [
    3,
    text.length,
  ])
  assert.equal(report.sources[0].samples[0].submittedExcerpt, phrase)
  assert.equal(report.sources[0].samples[0].sourceExcerpt, null)
  assert.doesNotMatch(
    renderReportExport('json', input),
    /source rights absent/u,
  )
  const csv = renderReportExport('csv', input)
  assert.match(csv, /"'=SUM\(1,2\) <em>""Field report""<\/em>"/u)
  assert.match(csv, /"'@Source"/u)
  for (const format of ['html', 'print']) {
    const html = renderReportExport(format, input)
    assert.match(html, /&lt;em&gt;&quot;Field report&quot;&lt;\/em&gt;/u)
    assert.doesNotMatch(html, /<em>|source rights absent/u)
    assert.match(html, /@media print/u)
  }
  input.report.sources[0].provenance.license =
    'https://creativecommons.org/licenses/by/4.0/'
  assert.equal(
    reportExportData(input).sources[0].samples[0].sourceExcerpt,
    'source rights absent',
  )
  const excluded = reportExportData({
    ...input,
    filters: scoreFilters.parse({ excludedSourceIds: [sourceId] }),
  })
  assert.equal(excluded.score.status, 'no-coverage')
  assert.equal(excluded.sources[0].eligibleMatches, 0)
  assert.deepEqual(excluded.sources[0].samples, [])
})
