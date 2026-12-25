import { validateRange } from './comparison-evidence.js'
import {
  type Embed,
  embeddedPassage,
  embeddingBatchSize,
  embeddingProfile,
  EmbeddingUnavailable,
} from './embedding-client.js'
import type { PrismaClient } from './generated/prisma/client.js'
import type { TextRange } from './similarity-score.js'

const windowSize = 900
export const sourceWindowLimit = 32
export const queryWindowLimit = 8

export function passageWindows(text: string, ranges: TextRange[], cap: number) {
  const windows = []
  for (const range of ranges) {
    validateRange(text, range)
    for (let left = range[0]; left < range[1];) {
      let right = Math.min(left + windowSize, range[1])
      if (right < range[1]) {
        if (/[\uDC00-\uDFFF]/u.test(text[right]!)) right--
        const split = text.slice(left, right).search(/\s\S*$/u)
        if (split >= windowSize / 2) right = left + split + 1
      }
      const chunk = text.slice(left, right)
      const phrase = chunk.trim()
      if (phrase && /[\p{L}\p{N}]/u.test(phrase)) {
        if (windows.length === cap) return { windows, truncated: true }
        const startUtf16 = left + chunk.length - chunk.trimStart().length
        windows.push({ startUtf16, text: phrase })
      }
      left = right
    }
  }
  return { windows, truncated: false }
}

export async function embedWindows(
  embed: Embed,
  windows: ReturnType<typeof passageWindows>['windows'],
  signal: AbortSignal,
) {
  const result = []
  for (let start = 0; start < windows.length; start += embeddingBatchSize) {
    signal.throwIfAborted()
    const batch = windows.slice(start, start + embeddingBatchSize)
    const vectors = await embed(
      batch.map(({ text }) => text),
      signal,
    )
    if (vectors.length !== batch.length) throw new EmbeddingUnavailable()
    for (const [offset, window] of batch.entries()) {
      const validated = embeddedPassage.safeParse(vectors[offset])
      if (!validated.success) throw new EmbeddingUnavailable()
      const { endUtf16, vector, truncated } = validated.data
      validateRange(window.text, [0, endUtf16])
      result.push({
        ordinal: start + offset,
        startUtf16: window.startUtf16,
        endUtf16: window.startUtf16 + endUtf16,
        vector,
        truncated,
      })
    }
  }
  return result
}

export class SemanticIndex {
  private building = false

  constructor(
    private readonly database: PrismaClient,
    private readonly embed: Embed,
  ) {}

  async build(ownerId: string, sourceId: string) {
    const source = await this.database.sourceDocument.findFirst({
      where: { id: sourceId, ownerId },
      select: {
        text: true,
        textSha256: true,
        passages: {
          orderBy: { ordinal: 'asc' },
          take: sourceWindowLimit + 1,
          select: { startUtf16: true, endUtf16: true },
        },
      },
    })
    if (!source) return 404 as const
    if (this.building) return 429 as const
    this.building = true
    try {
      const plan = passageWindows(
        source.text,
        source.passages.map(({ startUtf16, endUtf16 }) => [
          startUtf16,
          endUtf16,
        ]),
        sourceWindowLimit,
      )
      if (!plan.windows.length) return 422 as const
      const began = AbortSignal.timeout(28_000)
      const vectors = await embedWindows(this.embed, plan.windows, began)
      const truncated =
        plan.truncated ||
        source.passages.length > sourceWindowLimit ||
        vectors.some((window) => window.truncated)
      began.throwIfAborted()
      return await this.database.$transaction(async (transaction) => {
        const owned = await transaction.$queryRaw<{ id: string }[]>`
          SELECT "id" FROM "SourceDocument"
          WHERE "id" = ${sourceId}::uuid AND "ownerId" = ${ownerId}::uuid
            AND "textSha256" = ${source.textSha256} FOR UPDATE
        `
        if (!owned.length) return 404 as const
        await transaction.sourceEmbeddingSet.deleteMany({
          where: { sourceId, profile: embeddingProfile },
        })
        await transaction.sourceEmbeddingSet.create({
          data: { sourceId, profile: embeddingProfile, truncated },
        })
        const payload = JSON.stringify(
          vectors.map(({ ordinal, startUtf16, endUtf16, vector }) => ({
            ordinal,
            startUtf16,
            endUtf16,
            embedding: JSON.stringify(vector),
          })),
        )
        await transaction.$executeRaw`
          INSERT INTO "PassageEmbedding" ("sourceId", "profile", "ordinal", "startUtf16", "endUtf16", "embedding")
          SELECT ${sourceId}::uuid, ${embeddingProfile}, entry.ordinal,
            entry."startUtf16", entry."endUtf16", entry.embedding::vector(384)
          FROM jsonb_to_recordset(${payload}::jsonb)
            AS entry(ordinal integer, "startUtf16" integer, "endUtf16" integer, embedding text)
        `
        return {
          profile: embeddingProfile,
          indexedWindows: vectors.length,
          truncated,
        }
      })
    } catch {
      return 503 as const
    } finally {
      this.building = false
    }
  }
}
