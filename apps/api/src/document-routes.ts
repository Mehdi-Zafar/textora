import express, { Router, type RequestHandler } from 'express'
import { z } from 'zod'
import { requireOrigin, requireSession, sessionCookieName } from './auth.js'
import { DocumentStore, documentTitle } from './documents.js'
import { createUploadHandlers, uploadHandlers } from './document-upload.js'
import { sendError } from './errors.js'
import type { PrismaClient } from './generated/prisma/client.js'
import { organizationRoutes } from './organization.js'
import { defaultLimits } from './quotas.js'
import type { BlobStorage } from './storage.js'
import { compareVersions } from './version-comparison.js'

const documentParams = z.object({ documentId: z.uuidv4() })
const versionParams = documentParams.extend({ versionId: z.uuidv4() })
const documentPath = '/:documentId'
const versionsPath = '/:documentId/versions'
const versionPath = `${versionsPath}/:versionId`
const comparisonPath = `${versionsPath}/compare`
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
  folder: z.union([z.uuidv4(), z.literal('unfiled')]).optional(),
  tag: z.uuidv4().optional(),
  sort: z.enum(['newest', 'oldest', 'title']).default('newest'),
})
const cursorSchema = z.tuple([z.iso.datetime(), z.uuidv4()])
const renameBody = z.strictObject({ title: documentTitle })
const versionsQuery = z.strictObject({
  before: z
    .string()
    .regex(/^[1-9][0-9]{0,9}$/u)
    .transform(Number)
    .pipe(z.number().max(2_147_483_647))
    .optional(),
})
const versionId = z.uuidv4().transform((id) => id.toLowerCase())
const comparisonQuery = z
  .strictObject({ before: versionId, after: versionId })
  .refine(({ before, after }) => before !== after)

export function documentRoutes(
  database: PrismaClient | undefined,
  storage: BlobStorage | undefined,
  origin: string,
  upload = createUploadHandlers(undefined),
  limits = defaultLimits,
) {
  const router = Router({ caseSensitive: true, strict: true })
  router.use(organizationRoutes(database, origin))
  if (!database || !storage) {
    const unavailable: RequestHandler = (_request, response) =>
      sendError(response, 503)
    router.get(
      ['/', documentPath, versionsPath, versionPath, contentPath, previewPath],
      unavailable,
    )
    router.post(['/', '/batch', versionsPath], unavailable)
    router.patch(documentPath, unavailable)
    router.delete(documentPath, unavailable)
    return router
  }

  const documents = new DocumentStore(database, storage, limits)
  const authenticated = requireSession(database, sessionCookieName(origin))
  const sameOrigin = requireOrigin(origin)

  router.post(
    '/',
    authenticated,
    sameOrigin,
    ...uploadHandlers(documents, upload),
  )
  router.post('/batch', authenticated, sameOrigin, ...upload.batch(documents))

  router.post(
    versionsPath,
    authenticated,
    sameOrigin,
    async (request, response, next) => {
      const params = documentParams.safeParse(request.params)
      if (!params.success) return sendError(response, 404)
      const document = await documents.get(
        response.locals.user.id,
        params.data.documentId,
      )
      if (!document) return sendError(response, 404)
      if (!request.is('multipart/form-data')) return sendError(response, 415)
      response.locals.versionDocumentId = document.id
      next()
    },
    ...upload(false, async (response, { mediaType, bytes }, extraction) => {
      const documentId: string = response.locals.versionDocumentId
      const version = await documents.addVersion(
        response.locals.user.id,
        documentId,
        mediaType,
        bytes,
        extraction,
      )
      if (!version) {
        sendError(response, 404)
        return
      }
      response
        .location(`/v1/documents/${documentId}/versions/${version.id}`)
        .status(201)
        .json({ version })
    }),
  )

  router.get(versionsPath, authenticated, async (request, response) => {
    const params = documentParams.safeParse(request.params)
    if (!params.success) return sendError(response, 404)
    const query = versionsQuery.safeParse(request.query)
    if (!query.success) return sendError(response, 400)
    const history = await documents.versions(
      response.locals.user.id,
      params.data.documentId,
      query.data.before,
    )
    if (!history) return sendError(response, 404)
    response.json(history)
  })

  router.get(comparisonPath, authenticated, async (request, response) => {
    const params = documentParams.safeParse(request.params)
    if (!params.success) return sendError(response, 404)
    const query = comparisonQuery.safeParse(request.query)
    if (!query.success) return sendError(response, 400)
    const { before, after } = query.data
    const comparison = await compareVersions(
      database,
      response.locals.user.id,
      params.data.documentId,
      before,
      after,
    )
    if (!comparison) return sendError(response, 404)
    response.json(comparison)
  })

  router.get(versionPath, authenticated, async (request, response) => {
    const params = versionParams.safeParse(request.params)
    if (!params.success) return sendError(response, 404)
    const { documentId, versionId } = params.data
    const version = await documents.version(
      response.locals.user.id,
      documentId,
      versionId,
    )
    if (!version) return sendError(response, 404)
    response.json({ version })
  })

  router.get('/', authenticated, async (request, response) => {
    const query = listQuery.safeParse(request.query)
    if (!query.success) return sendError(response, 400)
    const { cursor, ...filters } = query.data
    const ownerId: string = response.locals.user.id
    let after
    if (cursor && filters.sort === 'title') {
      const parsed = z.uuidv4().safeParse(cursor)
      if (!parsed.success) return sendError(response, 400)
      const document = await documents.get(ownerId, parsed.data)
      if (!document) return sendError(response, 404)
      after = { id: document.id, title: document.title }
    } else if (cursor) {
      const parsed = cursorSchema.safeParse(cursor.split('|'))
      if (!parsed.success) return sendError(response, 400)
      const [createdAt, id] = parsed.data
      after = { id, createdAt: new Date(createdAt) }
    }
    response.json(await documents.list(ownerId, filters, after))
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
