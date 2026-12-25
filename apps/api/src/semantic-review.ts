import type { z } from 'zod'
import { excerpt } from './comparison-evidence.js'
import {
  type Embed,
  embeddingProfile,
  embeddingVector,
} from './embedding-client.js'
import { Prisma, type PrismaClient } from './generated/prisma/client.js'
import {
  embedWindows,
  passageWindows,
  queryWindowLimit,
} from './semantic-index.js'
import policy from './semantic-policy.json' with { type: 'json' }
import type { TextRange } from './similarity-score.js'
import type { embeddedPassage } from './embedding-client.js'

// F05 must verify the locked ranking profile before report access is released.
export const semanticReviewReleased =
  policy.released && policy.profile === embeddingProfile
export const semanticReviewDefaults = {
  minimumCosine: policy.minimumCosine,
  topK: policy.topK,
}
type Ranking = { minimumCosine: number; topK: number }
type Query = {
  ordinal: number
  vector: z.infer<typeof embeddedPassage>['vector']
}
type Rank = {
  sourceId: string
  ordinal: number
  startUtf16: number
  endUtf16: number
  queryOrdinal: number
  cosine: number
}

export async function rankSemanticWindows(
  database: Pick<PrismaClient, '$queryRaw'>,
  ownerId: string,
  sourceIds: string[],
  queries: Query[],
  { minimumCosine, topK }: Ranking = semanticReviewDefaults,
) {
  if (
    !Number.isFinite(minimumCosine) ||
    minimumCosine < 0 ||
    minimumCosine > 1 ||
    !Number.isInteger(topK) ||
    topK < 1 ||
    topK > 20 ||
    sourceIds.length > 20 ||
    queries.length > queryWindowLimit ||
    queries.some(({ vector }) => !embeddingVector.safeParse(vector).success)
  )
    throw new RangeError('Invalid semantic ranking bounds.')
  if (!sourceIds.length || !queries.length) return []
  const queryRows = JSON.stringify(
    queries.map(({ ordinal, vector }) => ({
      ordinal,
      embedding: JSON.stringify(vector),
    })),
  )
  return database.$queryRaw<Rank[]>`
    WITH corpus AS MATERIALIZED (
      SELECT w."sourceId", w.ordinal, w."startUtf16", w."endUtf16", w.embedding
      FROM "SourceDocument" source
      JOIN "PassageEmbedding" w ON w."sourceId" = source.id
      WHERE source."ownerId" = ${ownerId}::uuid AND w.profile = ${embeddingProfile}
        AND source.id IN (${Prisma.join(sourceIds.map((id) => Prisma.sql`${id}::uuid`))})
    ), nearest AS (
      SELECT hit.*, q.ordinal AS "queryOrdinal"
      FROM jsonb_to_recordset(${queryRows}::jsonb) AS q(ordinal integer, embedding text)
      CROSS JOIN LATERAL (
        SELECT w."sourceId", w.ordinal, w."startUtf16", w."endUtf16",
          w.embedding <=> q.embedding::vector(384) AS distance
        FROM corpus w
        WHERE w.embedding <=> q.embedding::vector(384) <= 1.0 - ${minimumCosine}::float8
        ORDER BY distance, w."sourceId", w.ordinal
        LIMIT ${topK}
      ) hit
    ), unique_sources AS (
      SELECT DISTINCT ON ("sourceId", ordinal) *
      FROM nearest
      ORDER BY "sourceId", ordinal, distance, "queryOrdinal"
    )
    SELECT "sourceId", ordinal, "startUtf16", "endUtf16", "queryOrdinal",
      LEAST(1.0, 1.0 - distance) AS cosine
    FROM unique_sources
    ORDER BY distance, "sourceId", ordinal, "queryOrdinal"
    LIMIT ${topK}
  `
}

export function semanticReview(database: PrismaClient, embed: Embed) {
  return async (
    ownerId: string,
    sourceIds: string[],
    text: string,
    paragraphs: TextRange[],
  ) => {
    const where = {
      sourceId: { in: sourceIds },
      profile: embeddingProfile,
      source: { ownerId },
    }
    // Avoid sending text to the local analyzer when none of the selected sources are indexed.
    const available = await database.sourceEmbeddingSet.count({ where })
    const plan = passageWindows(text, paragraphs, queryWindowLimit)
    const queries = available
      ? await embedWindows(embed, plan.windows, AbortSignal.timeout(15_000))
      : []
    return database.$transaction(
      async (transaction) => {
        const sets = await transaction.sourceEmbeddingSet.findMany({
          where,
          select: {
            sourceId: true,
            truncated: true,
            _count: { select: { windows: true } },
          },
        })
        const ranks = await rankSemanticWindows(
          transaction,
          ownerId,
          sets.map(({ sourceId }) => sourceId),
          queries,
        )
        const sources = await transaction.sourceDocument.findMany({
          where: {
            ownerId,
            id: { in: [...new Set(ranks.map(({ sourceId }) => sourceId))] },
          },
          select: {
            id: true,
            text: true,
            textSha256: true,
            provenance: {
              orderBy: [{ createdAt: 'asc' }, { id: 'asc' }],
              take: 1,
              select: { title: true, origin: true, license: true },
            },
          },
        })
        const byId = new Map(sources.map((source) => [source.id, source]))
        return {
          profile: embeddingProfile,
          ...semanticReviewDefaults,
          coverage: {
            requestedSources: sourceIds.length,
            comparedSources: queries.length ? sets.length : 0,
            indexedSources: sets.length,
            indexedWindows: sets.reduce(
              (total, set) => total + set._count.windows,
              0,
            ),
            truncatedSources: sets.filter(({ truncated }) => truncated).length,
            queryWindows: queries.length,
            queryTruncated:
              plan.truncated || queries.some(({ truncated }) => truncated),
          },
          candidates: ranks.map((rank) => {
            const source = byId.get(rank.sourceId)!
            const query = queries[rank.queryOrdinal]!
            const submittedRange: TextRange = [query.startUtf16, query.endUtf16]
            const sourceRange: TextRange = [rank.startUtf16, rank.endUtf16]
            return {
              sourceId: source.id,
              sourceTextSha256: source.textSha256,
              cosine: rank.cosine,
              provenance: source.provenance[0] ?? null,
              submitted: {
                range: submittedRange,
                ...excerpt(text, submittedRange),
              },
              source: {
                range: sourceRange,
                ...excerpt(source.text, sourceRange),
              },
            }
          }),
        }
      },
      { isolationLevel: Prisma.TransactionIsolationLevel.RepeatableRead },
    )
  }
}

export type SemanticReview = ReturnType<typeof semanticReview>
