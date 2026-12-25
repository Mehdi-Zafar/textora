import express, { Router } from 'express'
import { z } from 'zod'
import { requireOrigin, requireSession, sessionCookieName } from './auth.js'
import { prismaCode } from './database.js'
import { sendError } from './errors.js'
import type { PrismaClient } from './generated/prisma/client.js'

const id = z.uuidv4().transform((value) => value.toLowerCase())
const kind = z.enum(['folder', 'tag'])
const nameBody = z.strictObject({
  name: z
    .string()
    .trim()
    .min(1)
    .max(80)
    .refine((value) => !/[\p{Cc}\p{Cs}]/u.test(value)),
})
const labelsBody = z.strictObject({
  folderId: id.nullable(),
  tagIds: z
    .array(id)
    .max(10)
    .refine((ids) => new Set(ids).size === ids.length),
})
const directory = '/organization'
const labelPath = '/organization/:labelId'
const assignment = '/:documentId/organization'
const labelFields = { id: true, kind: true, name: true } as const

export function organizationRoutes(
  database: PrismaClient | undefined,
  origin: string,
) {
  const router = Router({ caseSensitive: true, strict: true })
  if (!database) {
    router.all([directory, labelPath, assignment], (_request, response) =>
      sendError(response, 503),
    )
    return router
  }
  const auth = requireSession(database, sessionCookieName(origin))
  const write = [
    auth,
    requireOrigin(origin),
    express.json({ limit: '4kb', inflate: false }),
  ]
  router.get(directory, auth, async (_request, response) => {
    const labels = await database.libraryLabel.findMany({
      where: { ownerId: response.locals.user.id },
      orderBy: [{ kind: 'asc' }, { name: 'asc' }, { id: 'asc' }],
      select: labelFields,
    })
    response.json({ labels })
  })
  for (const method of ['post', 'patch'] as const) {
    router[method](
      method === 'post' ? directory : labelPath,
      ...write,
      async (request, response) => {
        if (!request.is('application/json')) return sendError(response, 415)
        const ownerId: string = response.locals.user.id
        try {
          if (method === 'post') {
            const input = nameBody.extend({ kind }).safeParse(request.body)
            if (!input.success) return sendError(response, 400)
            const label = await database.$transaction(async (tx) => {
              // Serialize directory growth for one owner.
              await tx.$queryRaw`SELECT id FROM "User" WHERE id = ${ownerId}::uuid FOR UPDATE`
              if ((await tx.libraryLabel.count({ where: { ownerId } })) >= 200)
                return null
              return tx.libraryLabel.create({
                data: { ...input.data, ownerId },
                select: labelFields,
              })
            })
            return label
              ? response.status(201).json({ label })
              : sendError(response, 429)
          }
          const labelId = id.safeParse(request.params.labelId)
          const input = nameBody.safeParse(request.body)
          if (!labelId.success) return sendError(response, 404)
          if (!input.success) return sendError(response, 400)
          const label = await database.libraryLabel.update({
            where: { id: labelId.data, ownerId },
            data: input.data,
            select: labelFields,
          })
          response.json({ label })
        } catch (error) {
          if (prismaCode(error, 'P2002'))
            return sendError(response, 409, {
              code: 'LABEL_NAME_CONFLICT',
              message: 'A label of this type already uses that name.',
            })
          if (prismaCode(error, 'P2025')) return sendError(response, 404)
          throw error
        }
      },
    )
  }
  router.delete(
    labelPath,
    auth,
    requireOrigin(origin),
    async (request, response) => {
      const labelId = id.safeParse(request.params.labelId)
      if (!labelId.success) return sendError(response, 404)
      const removed = await database.libraryLabel.deleteMany({
        where: { id: labelId.data, ownerId: response.locals.user.id },
      })
      return removed.count
        ? response.status(204).end()
        : sendError(response, 404)
    },
  )
  router.put(assignment, ...write, async (request, response) => {
    const documentId = id.safeParse(request.params.documentId)
    if (!documentId.success) return sendError(response, 404)
    if (!request.is('application/json')) return sendError(response, 415)
    const input = labelsBody.safeParse(request.body)
    if (!input.success) return sendError(response, 400)
    const ownerId: string = response.locals.user.id
    const { folderId, tagIds } = input.data
    try {
      const changed = await database.$transaction(async (tx) => {
        const [document] = await tx.$queryRaw<{ id: string }[]>`
          SELECT id FROM "Document" WHERE id = ${documentId.data}::uuid
            AND "ownerId" = ${ownerId}::uuid AND state = 'READY' FOR UPDATE
        `
        if (!document) return false
        const labels = await tx.libraryLabel.findMany({
          where: {
            ownerId,
            OR: [
              { kind: 'folder', id: { in: folderId ? [folderId] : [] } },
              { kind: 'tag', id: { in: tagIds } },
            ],
          },
          select: labelFields,
        })
        if (labels.length !== tagIds.length + Number(!!folderId)) return false
        await tx.documentLabel.deleteMany({
          where: { documentId: document.id, ownerId },
        })
        await tx.documentLabel.createMany({
          data: labels.map((label) => ({
            ownerId,
            documentId: document.id,
            labelId: label.id,
            kind: label.kind,
          })),
        })
        return true
      })
      return changed ? response.status(204).end() : sendError(response, 404)
    } catch (error) {
      if (prismaCode(error, 'P2003')) return sendError(response, 404)
      throw error
    }
  })
  return router
}
