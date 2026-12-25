import type { Prisma, PrismaClient } from './generated/prisma/client.js'
import { sha256 } from './hash.js'

export const lexicalProfile = 'unicode-words-v1'
const pageSize = 25
const passageFields = {
  ordinal: true,
  startUtf16: true,
  endUtf16: true,
} as const
const summaryFields = {
  id: true,
  createdAt: true,
  textSha256: true,
  extractionProfile: true,
  segmentationProfile: true,
  indexProfile: true,
  provenance: {
    orderBy: [{ createdAt: 'asc' }, { id: 'asc' }],
    take: 1,
    select: {
      title: true,
      origin: true,
      mediaType: true,
      fileSha256: true,
      license: true,
    },
  },
} satisfies Prisma.SourceDocumentSelect

function terms(text: string) {
  const unique = new Set<string>()
  for (const [word] of text
    .normalize('NFKC')
    .toLowerCase()
    .matchAll(/[\p{L}\p{N}][\p{L}\p{N}\p{M}]*/gu)) {
    unique.add(word.length <= 128 ? word : `#${sha256(word)}`)
  }
  return [...unique]
}

export class SourceIndex {
  constructor(private readonly database: PrismaClient) {}

  async build(ownerId: string, sourceId: string, force = false) {
    return this.database.$transaction(
      async (transaction) => {
        const [source] = await transaction.$queryRaw<
          { indexProfile: string | null; text: string }[]
        >`
        SELECT "indexProfile", "text" FROM "SourceDocument"
        WHERE "id" = ${sourceId}::uuid AND "ownerId" = ${ownerId}::uuid
        FOR UPDATE
      `
        if (!source) return false
        if (!force && source.indexProfile === lexicalProfile) return true

        const passages = await transaction.sourcePassage.findMany({
          where: { sourceId },
          select: passageFields,
        })
        const totalLength = passages.reduce(
          (length, passage) => length + passage.endUtf16 - passage.startUtf16,
          0,
        )
        if (totalLength > 8_000_000)
          throw new RangeError(
            'Source passages exceed the lexical index limit.',
          )
        const batchSize = 1000
        for (let start = 0; start < passages.length; start += batchSize) {
          const batch = passages
            .slice(start, start + batchSize)
            .map((passage) => ({
              ordinal: passage.ordinal,
              terms: terms(
                source.text.slice(passage.startUtf16, passage.endUtf16),
              ),
            }))
          await transaction.$executeRaw`
          UPDATE "SourcePassage" AS passage SET "terms" = indexed.terms
          FROM jsonb_to_recordset(${JSON.stringify(batch)}::jsonb) AS indexed(ordinal integer, terms text[])
          WHERE passage."sourceId" = ${sourceId}::uuid AND passage.ordinal = indexed.ordinal
        `
        }
        await transaction.sourceDocument.update({
          where: { id: sourceId, ownerId },
          data: { indexProfile: lexicalProfile },
          select: { id: true },
        })
        return true
      },
      { timeout: 30_000 },
    )
  }

  get(ownerId: string, sourceId: string) {
    return this.database.sourceDocument.findUnique({
      where: { id: sourceId, ownerId, indexProfile: lexicalProfile },
      select: summaryFields,
    })
  }

  async list(ownerId: string, after?: string) {
    const rows = await this.database.sourceDocument.findMany({
      where: {
        ownerId,
        indexProfile: lexicalProfile,
        id: after ? { gt: after } : undefined,
      },
      orderBy: { id: 'asc' },
      take: pageSize + 1,
      select: summaryFields,
    })
    const sources = rows.slice(0, pageSize)
    return {
      sources,
      nextCursor: rows.length > pageSize ? sources.at(-1)!.id : null,
    }
  }

  async findPassages(
    ownerId: string,
    sourceId: string,
    query: string,
    after: number,
  ) {
    const queryTerms = terms(query)
    const source = await this.database.sourceDocument.findUnique({
      where: { id: sourceId, ownerId, indexProfile: lexicalProfile },
      select: {
        passages: {
          where: {
            ordinal: { gt: after },
            terms: queryTerms.length
              ? { hasEvery: queryTerms }
              : { hasSome: [] },
          },
          orderBy: { ordinal: 'asc' },
          take: pageSize + 1,
          select: passageFields,
        },
      },
    })
    if (!source) return null
    const passages = source.passages.slice(0, pageSize)
    return {
      passages,
      nextCursor:
        source.passages.length > pageSize ? passages.at(-1)!.ordinal : null,
    }
  }
}
