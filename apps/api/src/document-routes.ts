import express, { Router, type RequestHandler } from 'express'
import { z } from 'zod'
import { requireOrigin, requireSession, sessionCookieName } from './auth.js'
import { DocumentStore, documentTitle } from './documents.js'
import { uploadHandlers } from './document-upload.js'
import type { ExtractDocument } from './extraction.js'
import { sendError } from './errors.js'
import type { PrismaClient } from './generated/prisma/client.js'
import type { BlobStorage } from './storage.js'

const documentParams = z.object({ documentId: z.uuidv4() })
const versionParams = documentParams.extend({ versionId: z.uuidv4() })
const documentPath = '/:documentId'
const contentPath = '/:documentId/versions/:versionId/content'
const previewPath = '/:documentId/versions/:versionId/preview'
const listQuery = z.strictObject({
  q: z
    .string()
    .trim()
    .max(120)
    .refine((value) => !/[\p{Cc}\p{Cs}]/u.test(value))
    .default(''),
  cursor: z.string().max(64).optional(),
})
const cursorSchema = z.tuple([z.iso.datetime(), z.uuidv4()])
const renameBody = z.strictObject({ title: documentTitle })

export function documentRoutes(
  database: PrismaClient | undefined,
  storage: BlobStorage | undefined,
  origin: string,
  extract?: ExtractDocument,
) {
  const router = Router({ caseSensitive: true, strict: true })
  if (!database || !storage) {
    const unavailable: RequestHandler = (_request, response) =>
      sendError(response, 503)
    router.get(['/', documentPath, contentPath, previewPath], unavailable)
    router.post('/', unavailable)
    router.patch(documentPath, unavailable)
    router.delete(documentPath, unavailable)
    return router
  }

  const documents = new DocumentStore(database, storage)
  const authenticated = requireSession(database, sessionCookieName(origin))
  const sameOrigin = requireOrigin(origin)

  router.post(
    '/',
    authenticated,
    sameOrigin,
    ...uploadHandlers(documents, extract),
  )
  router.get('/', authenticated, async (request, response) => {
    const query = listQuery.safeParse(request.query)
    if (!query.success) return sendError(response, 400)
    const { q, cursor } = query.data
    if (!cursor)
      return response.json(await documents.list(response.locals.user.id, q))
    const after = cursorSchema.safeParse(cursor.split('|'))
    if (!after.success) return sendError(response, 400)
    const [createdAt, id] = after.data
    response.json(
      await documents.list(response.locals.user.id, q, {
        createdAt: new Date(createdAt),
        id,
      }),
    )
  })

  router.get(documentPath, authenticated, async (request, response) => {
    const params = documentParams.safeParse(request.params)
    if (!params.success) return sendError(response, 404)
    const document = await documents.get(
      response.locals.user.id,
      params.data.documentId,
    )
    if (!document) return sendError(response, 404)
    response.json({ document })
  })

  router.get(contentPath, authenticated, async (request, response) => {
    const params = versionParams.safeParse(request.params)
    if (!params.success) return sendError(response, 404)
    const { documentId, versionId } = params.data
    const bytes = await documents.content(
      response.locals.user.id,
      documentId,
      versionId,
    )
    if (!bytes) return sendError(response, 404)
    response.set({
      'Content-Type': 'application/octet-stream',
      'Content-Disposition': 'attachment; filename="document"',
      'Content-Length': String(bytes.byteLength),
      'X-Content-Type-Options': 'nosniff',
    })
    response.end(bytes)
  })

  router.get(previewPath, authenticated, async (request, response) => {
    const params = versionParams.safeParse(request.params)
    if (!params.success) return sendError(response, 404)
    const preview = await documents.preview(
      response.locals.user.id,
      params.data.documentId,
      params.data.versionId,
    )
    if (!preview) return sendError(response, 404)
    response.json({ preview })
  })

  router.patch(
    documentPath,
    authenticated,
    sameOrigin,
    express.json({ limit: '4kb', inflate: false }),
    async (request, response) => {
      const params = documentParams.safeParse(request.params)
      if (!params.success) return sendError(response, 404)
      if (!request.is('application/json')) return sendError(response, 415)
      const body = renameBody.safeParse(request.body)
      if (!body.success) return sendError(response, 400)
      const document = await documents.rename(
        response.locals.user.id,
        params.data.documentId,
        body.data.title,
      )
      if (!document) return sendError(response, 404)
      response.json({ document })
    },
  )

  router.delete(
    documentPath,
    authenticated,
    sameOrigin,
    async (request, response) => {
      const params = documentParams.safeParse(request.params)
      if (
        !params.success ||
        !(await documents.delete(
          response.locals.user.id,
          params.data.documentId,
        ))
      ) {
        return sendError(response, 404)
      }
      response.status(204).end()
    },
  )
  return router
}
