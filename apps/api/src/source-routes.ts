import { Router, type RequestHandler } from 'express'
import { z } from 'zod'
import { requireOrigin, requireSession, sessionCookieName } from './auth.js'
import type { createUploadHandlers } from './document-upload.js'
import { sendError } from './errors.js'
import type { PrismaClient } from './generated/prisma/client.js'
import { sha256 } from './hash.js'
import { defaultLimits } from './quotas.js'
import type { SemanticIndex } from './semantic-index.js'
import { SourceIndex } from './source-index.js'
import { SourceRepository } from './source-repository.js'

const sourceParams = z.object({ sourceId: z.uuidv4() })
const listQuery = z.strictObject({ cursor: z.uuidv4().optional() })
const searchQuery = z.strictObject({
  q: z
    .string()
    .trim()
    .min(1)
    .max(200)
    .refine((value) => !/[\p{Cc}\p{Cs}]/u.test(value)),
  cursor: z
    .string()
    .regex(/^(?:0|[1-9][0-9]{0,4})$/)
    .transform(Number)
    .optional(),
})

export function sourceRoutes(
  database: PrismaClient | undefined,
  origin: string,
  upload: ReturnType<typeof createUploadHandlers>,
  semantic?: SemanticIndex,
  limits = defaultLimits,
) {
  const router = Router({ caseSensitive: true, strict: true })
  if (!database) {
    const unavailable: RequestHandler = (_request, response) =>
      sendError(response, 503)
    router.get(['/', '/:sourceId', '/:sourceId/passages'], unavailable)
    router.post(
      ['/', '/:sourceId/rebuild', '/:sourceId/embeddings'],
      unavailable,
    )
    router.delete('/:sourceId', unavailable)
    return router
  }

  const repository = new SourceRepository(database, limits)
  const index = new SourceIndex(database)
  const authenticated = requireSession(database, sessionCookieName(origin))
  const sameOrigin = requireOrigin(origin)

  router.post(
    '/',
    authenticated,
    sameOrigin,
    ...upload(true, async (response, input, result) => {
      if (result.status !== 'ready' || result.paragraphs.length === 0) {
        sendError(response, 422)
        return
      }
      const ownerId: string = response.locals.user.id
      const originMetadata = { title: input.title, license: input.license }
      const { source, created } = await repository.create(ownerId, {
        text: result.text,
        extractionProfile: result.profile,
        segmentationProfile: 'paragraphs-v1',
        passages: result.paragraphs,
        provenance:
          input.origin === 'LOCAL_FILE'
            ? {
                ...originMetadata,
                origin: input.origin,
                mediaType: input.mediaType,
                fileSha256: sha256(input.bytes),
              }
            : { ...originMetadata, origin: input.origin },
      })
      if (!(await index.build(ownerId, source.id))) {
        sendError(response, 404)
        return
      }
      response
        .location(`/v1/sources/${source.id}`)
        .status(created ? 201 : 200)
        .json({ sourceId: source.id, created })
    }),
  )

  router.get('/', authenticated, async (request, response) => {
    const query = listQuery.safeParse(request.query)
    if (!query.success) return sendError(response, 400)
    response.json(await index.list(response.locals.user.id, query.data.cursor))
  })

  router.get('/:sourceId', authenticated, async (request, response) => {
    const params = sourceParams.safeParse(request.params)
    if (!params.success) return sendError(response, 404)
    const source = await index.get(
      response.locals.user.id,
      params.data.sourceId,
    )
    if (!source) return sendError(response, 404)
    response.json({ source })
  })

  router.delete(
    '/:sourceId',
    authenticated,
    sameOrigin,
    async (request, response) => {
      const params = sourceParams.safeParse(request.params)
      if (
        !params.success ||
        !(await repository.delete(
          response.locals.user.id,
          params.data.sourceId,
        ))
      )
        return sendError(response, 404)
      response.status(204).end()
    },
  )

  router.get(
    '/:sourceId/passages',
    authenticated,
    async (request, response) => {
      const params = sourceParams.safeParse(request.params)
      if (!params.success) return sendError(response, 404)
      const query = searchQuery.safeParse(request.query)
      if (!query.success) return sendError(response, 400)
      const matches = await index.findPassages(
        response.locals.user.id,
        params.data.sourceId,
        query.data.q,
        query.data.cursor ?? -1,
      )
      if (!matches) return sendError(response, 404)
      response.json(matches)
    },
  )

  router.post(
    '/:sourceId/embeddings',
    authenticated,
    sameOrigin,
    async (request, response) => {
      const params = sourceParams.safeParse(request.params)
      if (!params.success) return sendError(response, 404)
      if (!semantic) return sendError(response, 503)
      const result = await semantic.build(
        response.locals.user.id,
        params.data.sourceId,
      )
      if (typeof result === 'number') return sendError(response, result)
      return response.json(result)
    },
  )

  router.post(
    '/:sourceId/rebuild',
    authenticated,
    sameOrigin,
    async (request, response) => {
      const params = sourceParams.safeParse(request.params)
      if (
        !params.success ||
        !(await index.build(
          response.locals.user.id,
          params.data.sourceId,
          true,
        ))
      ) {
        return sendError(response, 404)
      }
      response.status(204).end()
    },
  )
  return router
}
