import { z } from 'zod'
import { citationData } from './citation-data.js'
import { writingAnalysis } from './writing-analysis.js'
import type { Prisma } from './generated/prisma/client.js'

export const documentMediaType = z.enum([
  'application/pdf',
  'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
  'text/plain',
])

const offset = z.number().int().min(0).max(2_000_000)
const span = z.tuple([offset, offset])
const spans = z.array(span).max(100_000)
const profile = z.literal('textora-extraction-v1')
const pageCount = z.number().int().min(0).max(100)
const statistics = z.object({
  words: z.number().int().min(0).max(50_000),
  characters: offset,
})
const extractedText = z
  .string()
  .max(2_000_000)
  .refine((text) => !text.includes('\0'))
const extractionSchema = z.discriminatedUnion('status', [
  z.object({
    status: z.literal('ready'),
    articleLicense: z.string().max(100).optional(),
    articleId: z.string().max(14).optional(),
    profile,
    text: extractedText,
    normalizedText: extractedText,
    mapping: z
      .array(z.tuple([offset, offset, offset, offset, z.boolean()]))
      .max(100_000),
    paragraphs: spans,
    sentences: spans,
    pages: z.array(span).max(100),
    headings: z
      .array(z.object({ level: z.number().int().min(1).max(9), range: span }))
      .max(100_000),
    quotations: spans,
    citations: spans,
    citationExtraction: citationData.optional(),
    writingAnalysis: writingAnalysis.optional(),
    bibliography: span.nullable(),
    statistics,
  }),
  z.object({ status: z.literal('no_text'), profile, pageCount }),
  z.object({
    status: z.enum(['empty', 'encrypted', 'invalid', 'limit']),
    profile,
  }),
])

type Extraction = z.infer<typeof extractionSchema>
export type SavedExtraction =
  | Extract<Extraction, { status: 'ready' | 'no_text' }>
  | { status: 'empty' | 'encrypted'; profile: typeof profile.value }
export type ExtractDocument = (
  type: z.infer<typeof documentMediaType> | 'application/vnd.textora.jats+xml',
  bytes: Buffer,
  signal?: AbortSignal,
) => Promise<Extraction>

export class ExtractionUnavailable extends Error {}

export function extractionClient(
  origin: string,
  token: string,
): ExtractDocument {
  return async (type, bytes, signal) => {
    try {
      const response = await fetch(`${origin}/v1/extract`, {
        method: 'POST',
        headers: { 'Content-Type': type, Authorization: `Bearer ${token}` },
        body: new Uint8Array(bytes),
        signal: AbortSignal.any([
          AbortSignal.timeout(16_000),
          ...(signal ? [signal] : []),
        ]),
        redirect: 'error',
      })
      if (!response.ok || !response.body) {
        await response.body?.cancel()
        throw new ExtractionUnavailable()
      }
      const chunks = []
      let length = 0
      for await (const chunk of response.body) {
        length += chunk.byteLength
        if (length > 32 * 1024 * 1024) throw new ExtractionUnavailable()
        chunks.push(chunk)
      }
      const data: unknown = JSON.parse(
        Buffer.concat(chunks, length).toString('utf8'),
      )
      return extractionSchema.parse(data)
    } catch {
      throw new ExtractionUnavailable()
    }
  }
}

export function previewFromSnapshot(value: Prisma.JsonValue) {
  const result = extractionSchema.parse(value)
  if (result.status === 'ready') {
    return {
      status: result.status,
      text: result.text,
      pages: result.pages,
      statistics: result.statistics,
    }
  }
  return result.status === 'no_text'
    ? { status: result.status, pageCount: result.pageCount }
    : { status: result.status }
}
