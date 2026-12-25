import { readFileSync } from 'node:fs'
import { createRequire } from 'node:module'
import { create as createFont } from 'fontkit'
import PDFDocument from 'pdfkit'
import {
  eligibleExcerpt,
  exportSourceExcerpt,
  type ReportExportInput,
} from './report-export.js'
import { reportMatch, reportView } from './report-view.js'

const require = createRequire(import.meta.url)
const regular = readFileSync(
  require.resolve('@expo-google-fonts/noto-sans/400Regular/NotoSans_400Regular.ttf'),
)
const bold = readFileSync(
  require.resolve('@expo-google-fonts/noto-sans/700Bold/NotoSans_700Bold.ttf'),
)
const font = createFont(regular)
if (!('characterSet' in font)) throw new Error('Expected a single report font.')
const glyphs = new Set(font.characterSet)

const samplesPerType = 2
const byteLimit = 4 * 1024 * 1024
const types = ['exact', 'near-exact'] as const
const modeNames = { exact: 'Exact', 'near-exact': 'Near-exact' }
const originNames = {
  LOCAL_FILE: 'Uploaded reference file',
  PASTED_TEXT: 'Pasted reference text',
  EXTERNAL: 'Retrieved open-access article',
  DOCUMENT_VERSION: 'Library document',
}
const coverageNames = {
  complete: 'Complete',
  truncated: 'Truncated',
  'input-limit': 'Input limit',
  unavailable: 'Unavailable',
}
const percent = new Intl.NumberFormat('en', { maximumFractionDigits: 1 })

function printable(text: string) {
  return Array.from(
    text.replace(/\r\n?/gu, '\n').replace(/\t/gu, ' '),
    (character) => {
      const point = character.codePointAt(0)!
      if (
        character === '\n' ||
        (!/[\p{Cc}\p{Cf}]/u.test(character) && glyphs.has(point))
      )
        return character
      return `[U+${point.toString(16).toUpperCase().padStart(4, '0')}]`
    },
  ).join('')
}

export function renderReportPdf({
  jobId,
  report,
  filters,
  createdAt,
  versionNumber,
  status,
  submittedText,
}: ReportExportInput): Promise<Buffer> {
  const view = reportView(jobId, report, filters)
  const { score } = view
  const doc = new PDFDocument({
    size: 'A4',
    margin: 48,
    bufferPages: true,
    info: {
      Title: 'Textora similarity report',
      Creator: 'Textora',
      CreationDate: createdAt,
      ModDate: createdAt,
    },
  })
  const chunks: Buffer[] = []
  let size = 0
  const result = new Promise<Buffer>((resolve, reject) => {
    doc.on('data', (chunk: Buffer) => {
      size += chunk.length
      if (size > byteLimit)
        doc.destroy(new Error('Report PDF byte limit exceeded.'))
      else chunks.push(chunk)
    })
    doc.once('end', () => resolve(Buffer.concat(chunks, size)))
    doc.once('error', reject)
  })

  function text(
    value: string,
    style: 'body' | 'label' | 'heading' | 'title' = 'body',
  ) {
    doc
      .font(style === 'body' ? 'regular' : 'bold')
      .fontSize(style === 'title' ? 25 : style === 'heading' ? 14 : 10)
      .fillColor(
        style === 'heading' || style === 'title' ? '#183650' : '#182431',
      )
      .text(printable(value), { lineGap: 2 })
  }

  function room(points: number) {
    if (doc.page.height - doc.page.margins.bottom - doc.y < points)
      doc.addPage()
  }

  function section(title: string) {
    room(58)
    doc.moveDown(0.6)
    text(title, 'heading')
  }

  try {
    doc.registerFont('regular', regular).registerFont('bold', bold)
    text('Similarity report', 'title')
    text(report.submittedTitle ?? `Document ${report.documentId}`, 'label')
    text(`Document version ${versionNumber} · ${report.versionId}`)
    text(`Report ${jobId} · ${createdAt.toISOString()}`)
    text(`File SHA-256 ${report.submittedFileSha256}`)

    section('Verified similarity')
    text(
      score.percentage === null
        ? 'Unavailable'
        : `${percent.format(score.percentage)}% verified similarity`,
      'label',
    )
    if (score.status === 'available')
      text(
        `${score.matchedWords} of ${score.eligibleWords} eligible words matched`,
      )
    else
      text(
        score.status === 'no-eligible-words'
          ? 'No words remain eligible under these filters.'
          : 'No comparable source coverage is available under these filters.',
      )
    text(
      `Total words ${score.totalWords} · Eligible words ${score.eligibleWords} · Exact ${score.exactWords} · Near-exact ${score.nearExactWords}`,
    )

    section('Applied filters')
    text(
      `Match types ${
        types
          .filter((mode) => filters.matchTypes.includes(mode))
          .map((mode) => modeNames[mode])
          .join(', ') || 'None'
      }`,
    )
    text(`Minimum match length ${filters.minimumMatchWords} words`)
    text(
      `Quotations ${filters.excludeQuotations ? 'excluded' : 'included'} · Bibliography ${filters.excludeBibliography ? 'excluded' : 'included'}`,
    )
    text(
      `Sources excluded ${view.sources.filter((source) => source.excluded).length}`,
    )

    section('Searched coverage')
    text(status === 'PARTIAL' ? 'Partial analysis' : 'Complete analysis')
    text(
      `Selected ${report.coverage.requestedSources} · Compared ${report.coverage.comparedSources} · Fully compared ${report.coverage.completeSources}`,
    )
    text(
      `Comparable under these filters ${score.comparableSources} · Sources with eligible matches ${view.sources.filter((source) => (source.matchedWords ?? 0) > 0).length}`,
    )
    text(
      `Profiles ${report.extractionProfile}, ${report.algorithms.exact}, ${report.algorithms.nearExact}, ${score.profile}`,
    )

    section('Sources and evidence')
    text(
      `The report shows up to ${samplesPerType} excerpts per match type per source. Source contributions can overlap.`,
    )
    if (report.connected) {
      text('Connected discovery', 'label')
      for (const { provider, status, requests, candidates } of report.connected
        .providers)
        text(
          `${provider} · ${status} · ${requests} search requests · ${candidates} candidates`,
        )
      text(
        `${report.connected.comparedSources} retrieved sources compared. Coverage is limited to the sources searched and compared.`,
      )
    }
    if (!view.sources.some((source) => source.matches.length))
      text('No eligible matches under these filters.')
    for (const [index, source] of view.sources.entries()) {
      room(104)
      doc.moveDown(0.65)
      text(
        `${index + 1}. ${source.provenance?.title || `Source ${index + 1}`}`,
        'label',
      )
      const origin = source.provenance
        ? originNames[source.provenance.origin]
        : 'Provenance unavailable'
      text(
        `${origin}${source.reference ? ` · Version ${source.reference.versionNumber}` : ''} · ${source.sourceId}`,
      )
      if (source.provenance?.license)
        text(`Recorded license ${source.provenance.license}`)
      if (source.external) {
        text(source.external.url)
        text(
          `Authors ${source.external.authors.join(', ') || 'Unavailable'} · Retrieved ${source.external.retrievedAt}`,
        )
      }
      text(
        `Exact coverage ${coverageNames[source.coverage.exact]} · Near-exact coverage ${coverageNames[source.coverage.nearExact]}`,
      )
      if (source.excluded) {
        text('Excluded by report filters')
        continue
      }
      text(
        source.matchedWords === null
          ? 'Source contribution unavailable'
          : `${source.matchedWords} eligible words matched`,
      )
      const samples = types.flatMap((mode) =>
        source.matches
          .filter((match) => match.type === mode)
          .slice(0, samplesPerType),
      )
      text(
        `Showing ${samples.length} of ${source.matches.length} eligible matches`,
      )
      const originals = report.sources[index]!
      for (const match of samples) {
        const saved = reportMatch(originals, match.matchIndex)!
        const submitted = eligibleExcerpt(
          match,
          view.excludedRanges,
          saved,
          submittedText,
        )
        room(100)
        doc.moveDown(0.4)
        text(
          `${modeNames[match.type]} match ${match.matchIndex + 1} · UTF-16 ranges`,
          'label',
        )
        text(
          `Submitted [${saved.submitted.join(', ')}) · Source [${saved.source.join(', ')})`,
        )
        text('Eligible submitted excerpt', 'label')
        text(submitted ?? 'Eligible words are beyond the saved excerpt.')
        text('Original source excerpt', 'label')
        text(
          exportSourceExcerpt(source, saved) ??
            'Source excerpt unavailable for export.',
        )
      }
    }

    const pages = doc.bufferedPageRange()
    for (let page = pages.start; page < pages.start + pages.count; page++) {
      doc.switchToPage(page)
      doc
        .font('regular')
        .fontSize(8)
        .fillColor('#475569')
        .text(
          `Textora · Page ${page + 1} of ${pages.count}`,
          48,
          doc.page.height - 32,
          { lineBreak: false },
        )
    }
    doc.end()
  } catch (error) {
    doc.destroy(
      error instanceof Error
        ? error
        : new Error('Report PDF generation failed.'),
    )
  }
  return result
}
