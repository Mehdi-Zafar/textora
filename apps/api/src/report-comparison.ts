import { z } from 'zod'
import { ComparisonUnavailable } from './comparison-client.js'
import { excerpt } from './comparison-evidence.js'
import type { PrismaClient } from './generated/prisma/client.js'
import { sha256 } from './hash.js'
import { versionScope, type SavedReport } from './local-analysis.js'
import { reportMatch } from './report-view.js'
import type { TextRange } from './similarity-score.js'

const passageLimit = 4_000
const citationDistance = 160
const citationLimit = 6
const offset = z.number().int().min(0).max(2_000_000)
const snapshot = z.object({
  text: z.string().max(2_000_000),
  quotations: z
    .array(z.tuple([offset, offset]))
    .max(100_000)
    .optional(),
  paragraphs: z
    .array(z.tuple([offset, offset]))
    .max(100_000)
    .optional(),
  citations: z
    .array(z.tuple([offset, offset]))
    .max(100_000)
    .optional(),
  citationExtraction: z.unknown().optional(),
  writingAnalysis: z.unknown().optional(),
})
type Snapshot = z.infer<typeof snapshot>
type Source = SavedReport['sources'][number]

function citationContext(
  { text, citations }: Snapshot,
  [start, end]: TextRange,
) {
  if (!citations) return null
  const context = []
  for (const range of citations) {
    if (
      range[1] <= start - citationDistance ||
      range[0] >= end + citationDistance
    )
      continue
    try {
      context.push({ range, ...excerpt(text, range) })
      if (context.length === citationLimit) break
    } catch (error) {
      if (!(error instanceof ComparisonUnavailable)) throw error
    }
  }
  return context
}

function passage(
  original: Snapshot | undefined,
  range: TextRange,
  saved: ReturnType<typeof excerpt>,
) {
  if (original) {
    try {
      const expanded = excerpt(original.text, range, passageLimit)
      if (expanded.text.startsWith(saved.text)) {
        return {
          range,
          ...expanded,
          citations: citationContext(original, range),
        }
      }
    } catch (error) {
      if (!(error instanceof ComparisonUnavailable)) throw error
    }
  }
  return { range, ...saved, citations: null }
}

export async function documentText(
  database: PrismaClient,
  ownerId: string,
  documentId: string,
  versionId: string,
) {
  const version = await database.documentVersion.findFirst({
    where: { ...versionScope({ ownerId, versionId }), documentId },
    select: {
      sha256: true,
      extraction: { select: { status: true, result: true } },
    },
  })
  if (!version) return null
  const result = snapshot.safeParse(
    version.extraction?.status === 'ready' ? version.extraction.result : null,
  )
  return {
    fileSha256: version.sha256,
    data: result.success ? result.data : undefined,
  }
}

async function sourceText(
  database: PrismaClient,
  ownerId: string,
  source: Source,
) {
  if (source.external) return { data: undefined }
  if (source.reference) {
    const { documentId, versionId } = source.reference
    const version = await documentText(database, ownerId, documentId, versionId)
    if (!version) return null
    return {
      data:
        version.data && sha256(version.data.text) === source.textSha256
          ? version.data
          : undefined,
    }
  }
  const row = await database.sourceDocument.findFirst({
    where: { id: source.sourceId, ownerId },
    select: { text: true, textSha256: true },
  })
  if (!row) return null
  return {
    data:
      row.textSha256 === source.textSha256 &&
      sha256(row.text) === source.textSha256
        ? { text: row.text }
        : undefined,
  }
}

export async function reportComparison(
  database: PrismaClient,
  ownerId: string,
  report: SavedReport,
  sourceId: string,
  matchIndex: number,
) {
  const source = report.sources.find((item) => item.sourceId === sourceId)
  if (!source) return null
  const match = reportMatch(source, matchIndex)
  if (!match) return null

  const [submitted, reference] = await Promise.all([
    documentText(database, ownerId, report.documentId, report.versionId),
    sourceText(database, ownerId, source),
  ])
  if (!submitted || !reference) return null

  const near = 'alignment' in match
  const alignment = near
    ? match.alignment.map((step, index) => ({
        ...step,
        submitted: match.alignmentRanges?.[index]?.submitted ?? null,
        source: match.alignmentRanges?.[index]?.source ?? null,
      }))
    : [
        {
          operation: 'equal' as const,
          wordCount: match.wordCount,
          submitted: match.submitted,
          source: match.source,
        },
      ]
  return {
    type: near ? 'near-exact' : 'exact',
    matchIndex,
    sourceId,
    reference: source.reference,
    submitted: passage(
      submitted.fileSha256 === report.submittedFileSha256
        ? submitted.data
        : undefined,
      match.submitted,
      match.submittedEvidence,
    ),
    source: passage(reference.data, match.source, match.sourceEvidence),
    alignment,
  }
}
