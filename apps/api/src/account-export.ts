import type { RequestHandler } from 'express'
import { Readable } from 'node:stream'
import { pipeline } from 'node:stream/promises'
import { DocumentStore } from './documents.js'
import { sendError } from './errors.js'
import type { PrismaClient } from './generated/prisma/client.js'
import { ownedAnalysis } from './local-analysis.js'
import { StorageError, type BlobStorage } from './storage.js'

async function* records<T extends { id: string }>(
  read: (after: string | undefined) => Promise<T[]>,
  authorized: () => Promise<boolean>,
) {
  let after: string | undefined
  for (;;) {
    if (!(await authorized())) throw new Error('Export authorization expired.')
    const rows = await read(after)
    if (!rows.length) return
    for (const row of rows) yield row
    after = rows.at(-1)!.id
  }
}

async function* accountRecords(
  database: PrismaClient,
  ownerId: string,
  authorized: () => Promise<boolean>,
  storage?: BlobStorage,
) {
  const account = await database.user.findUniqueOrThrow({
    where: { id: ownerId, deletionStartedAt: null },
    select: {
      id: true,
      email: true,
      displayName: true,
      createdAt: true,
      analysisNotifications: true,
      notificationsSince: true,
      notificationsReadAt: true,
    },
  })
  yield { kind: 'account', data: account }
  const orderBy = { id: 'asc' } as const
  const ownedDocument = { ownerId, state: 'READY' as const }
  for await (const data of records(
    (after) =>
      database.libraryLabel.findMany({
        where: { ownerId, id: { gt: after } },
        orderBy,
        take: 25,
      }),
    authorized,
  ))
    yield { kind: 'label', data }
  for await (const data of records(
    (after) =>
      database.document.findMany({
        where: { ...ownedDocument, id: { gt: after } },
        select: {
          id: true,
          title: true,
          createdAt: true,
          labels: { select: { labelId: true } },
        },
        orderBy,
        take: 25,
      }),
    authorized,
  ))
    yield { kind: 'document', data }

  const documents = storage && new DocumentStore(database, storage)
  for await (const data of records(
    (after) =>
      database.documentVersion.findMany({
        where: { document: ownedDocument, id: { gt: after } },
        include: { extraction: true },
        orderBy,
        take: 1,
      }),
    authorized,
  )) {
    const original = await documents?.content(ownerId, data.documentId, data.id)
    if (!original) throw new StorageError()
    if (!(await authorized())) throw new Error('Export authorization expired.')
    yield {
      kind: 'version',
      data: { ...data, originalBase64: original.toString('base64') },
    }
  }
  for await (const data of records(
    (after) =>
      database.sourceDocument.findMany({
        where: { ownerId, id: { gt: after } },
        include: { provenance: true },
        orderBy,
        take: 1,
      }),
    authorized,
  ))
    yield { kind: 'source', data }
  for await (const data of records(
    (after) =>
      database.analysisJob.findMany({
        where: { ...ownedAnalysis(ownerId), id: { gt: after } },
        select: {
          id: true,
          versionId: true,
          sourceIds: true,
          settings: true,
          connected: true,
          state: true,
          attempt: true,
          reason: true,
          createdAt: true,
          updatedAt: true,
          references: { select: { versionId: true } },
          report: {
            select: {
              createdAt: true,
              payload: true,
              referenceVerifications: true,
              shares: {
                select: {
                  id: true,
                  createdAt: true,
                  expiresAt: true,
                  summary: true,
                },
              },
            },
          },
        },
        orderBy,
        take: 1,
      }),
    authorized,
  )) {
    const { report, ...job } = data
    const sources = await database.sourceDocument.count({
      where: { id: { in: job.sourceIds }, ownerId },
    })
    yield {
      kind: 'analysis',
      data: {
        ...job,
        report: sources === job.sourceIds.length ? report : null,
      },
    }
  }
  for await (const data of records(
    (after) =>
      database.analysisBatch.findMany({
        where: { ownerId, id: { gt: after } },
        orderBy,
        take: 25,
      }),
    authorized,
  ))
    yield { kind: 'batch', data }
}

export function accountExport(
  database: PrismaClient,
  authorize: (
    request: Parameters<RequestHandler>[0],
    id: string,
  ) => Promise<boolean>,
  storage?: BlobStorage,
): RequestHandler {
  let exporting = false
  return async (request, response) => {
    if (request.method === 'HEAD')
      return response.status(405).set('Allow', 'GET').end()
    if (exporting) {
      response.set('Retry-After', '2')
      return sendError(response, 503)
    }
    const ownerId: string = response.locals.user.id
    if (
      !storage &&
      (await database.document.count({ where: { ownerId, state: 'READY' } }))
    )
      return sendError(response, 503)
    const authorized = () => authorize(request, ownerId)
    async function* archive() {
      yield '{"format":"textora-account-export-v1","records":['
      let separator = ''
      for await (const entry of accountRecords(
        database,
        ownerId,
        authorized,
        storage,
      )) {
        yield separator + JSON.stringify(entry)
        separator = ','
      }
      if (!(await authorized()))
        throw new Error('Export authorization expired.')
      yield ']}\n'
    }
    exporting = true
    try {
      response.set({
        'Content-Type': 'application/json; charset=utf-8',
        'Content-Disposition':
          'attachment; filename="textora-account-export.json"',
        'X-Content-Type-Options': 'nosniff',
        'Cross-Origin-Resource-Policy': 'same-origin',
      })
      response.setTimeout(30_000, () => response.destroy())
      await pipeline(Readable.from(archive()), response)
    } finally {
      exporting = false
    }
  }
}
