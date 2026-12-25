import express, { Router } from 'express'
import { z } from 'zod'
import { requireOrigin, requireSession, sessionCookieName } from './auth.js'
import {
  ComparisonUnavailable,
  type ComparisonClient,
} from './comparison-client.js'
import { excerpt } from './comparison-evidence.js'
import { sendError } from './errors.js'
import type { PrismaClient } from './generated/prisma/client.js'
import { lexicalProfile } from './source-index.js'

const paths = {
  exact: '/:documentId/versions/:versionId/exact-matches',
  nearExact: '/:documentId/versions/:versionId/near-exact-matches',
} as const
const ids = z.object({ documentId: z.uuidv4(), versionId: z.uuidv4() })
const selection = z.strictObject({ sourceId: z.uuidv4() })

export function comparisonRoutes(
  database: PrismaClient | undefined,
  origin: string,
  client: ComparisonClient | undefined,
) {
  const router = Router({ caseSensitive: true, strict: true })
  if (!database) {
    router.post(Object.values(paths), (_request, response) =>
      sendError(response, 503),
    )
    return router
  }

  let comparing = false
  for (const mode of ['exact', 'nearExact'] as const)
    router.post(
      paths[mode],
      requireSession(database, sessionCookieName(origin)),
      requireOrigin(origin),
      express.json({ limit: '4kb', inflate: false }),
      async (request, response) => {
        const params = ids.safeParse(request.params)
        if (!params.success) return sendError(response, 404)
        if (!request.is('application/json')) return sendError(response, 415)
        const input = selection.safeParse(request.body)
        if (!input.success) return sendError(response, 400)
        if (comparing) {
          response.set('Retry-After', '2')
          return sendError(response, 503)
        }

        const { documentId, versionId } = params.data
        const { sourceId } = input.data
        const ownerId: string = response.locals.user.id
        comparing = true
        try {
          // Project only the immutable comparison texts from the same authorized database snapshot.
          const [pair] = await database.$queryRaw<
            {
              submittedText: string | null
              sourceText: string
              submittedFileSha256: string
              sourceTextSha256: string
            }[]
          >`
          SELECT extraction.result->>'text' AS "submittedText", source.text AS "sourceText",
                 version.sha256 AS "submittedFileSha256", source."textSha256" AS "sourceTextSha256"
          FROM "DocumentVersion" AS version
          JOIN "Document" AS document ON document.id = version."documentId"
          JOIN "SourceDocument" AS source ON source."ownerId" = document."ownerId"
          LEFT JOIN "DocumentExtraction" AS extraction
            ON extraction."versionId" = version.id AND extraction.status = 'ready'
          WHERE document.id = ${documentId}::uuid AND version.id = ${versionId}::uuid
            AND document."ownerId" = ${ownerId}::uuid AND document.state = 'READY'
            AND source.id = ${sourceId}::uuid AND source."indexProfile" = ${lexicalProfile}
        `
          if (!pair) return sendError(response, 404)
          const {
            submittedText,
            sourceText,
            submittedFileSha256,
            sourceTextSha256,
          } = pair
          if (!submittedText) return sendError(response, 422)
          if (!client) return sendError(response, 503)
          const result = await client[mode](submittedText, sourceText)
          if (result === 'limit') return sendError(response, 413)
          const matches = result.matches.map((match) => {
            const submittedCount =
              'wordCount' in match ? match.wordCount : match.submittedWordCount
            const sourceCount =
              'wordCount' in match ? match.wordCount : match.sourceWordCount
            if (
              match.submittedWordStart + submittedCount >
                result.submittedWordCount ||
              match.sourceWordStart + sourceCount > result.sourceWordCount
            ) {
              throw new ComparisonUnavailable()
            }
            const submittedEvidence = excerpt(submittedText, match.submitted)
            return {
              ...match,
              sourceEvidence: excerpt(sourceText, match.source),
              ...('alignment' in match
                ? {
                    submittedEvidence,
                  }
                : {}),
            }
          })
          response.json({
            documentId,
            versionId,
            sourceId,
            submittedFileSha256,
            sourceTextSha256,
            ...result,
            matches,
          })
        } catch (error) {
          if (error instanceof ComparisonUnavailable)
            return sendError(response, 503)
          throw error
        } finally {
          comparing = false
        }
      },
    )
  return router
}
