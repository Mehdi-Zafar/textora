import { createHash } from 'node:crypto'
import { z } from 'zod'
import {
  documentMediaType,
  previewFromSnapshot,
  type SavedExtraction,
} from './extraction.js'
import type { DocumentState, PrismaClient } from './generated/prisma/client.js'
import { StorageError, validBlobSize, type BlobStorage } from './storage.js'

export const documentTitle = z
  .string()
  .trim()
  .min(1)
  .max(255)
  .refine((value) => !/[\p{Cc}\p{Cs}]/u.test(value))
const inputSchema = z.strictObject({
  title: documentTitle,
  mediaType: documentMediaType,
})

const versionMetadata = {
  id: true,
  number: true,
  mediaType: true,
  sizeBytes: true,
  createdAt: true,
} as const
const documentMetadata = {
  id: true,
  title: true,
  createdAt: true,
} as const
const latestVersion = {
  orderBy: { number: 'desc' },
  take: 1,
  select: versionMetadata,
} as const
const metadataSelect = { ...documentMetadata, versions: latestVersion } as const

function withVersion<T extends { versions: readonly unknown[] }>({
  versions: [version],
  ...metadata
}: T) {
  return version
    ? { ...metadata, version: version as T['versions'][number] }
    : null
}

export const documentPageSize = 25

function sha256(bytes: Uint8Array) {
  return createHash('sha256').update(bytes).digest('hex')
}

export class DocumentStore {
  constructor(
    private readonly database: PrismaClient,
    private readonly storage: BlobStorage,
  ) {}

  async create(
    ownerId: string,
    input: z.infer<typeof inputSchema>,
    bytes: Uint8Array,
    extraction?: SavedExtraction,
  ) {
    const { title, mediaType } = inputSchema.parse(input)
    if (!validBlobSize(bytes.byteLength))
      throw new RangeError('Invalid document size.')
    const data = Buffer.from(bytes)
    const sizeBytes = data.byteLength
    const document = await this.database.document.create({
      data: {
        ownerId,
        title,
        versions: {
          create: {
            number: 1,
            mediaType,
            sizeBytes,
            sha256: sha256(data),
            extraction: extraction
              ? {
                  create: {
                    profile: extraction.profile,
                    status: extraction.status,
                    result: extraction,
                  },
                }
              : undefined,
          },
        },
      },
      select: { ...documentMetadata, versions: { select: versionMetadata } },
    })
    const {
      versions: [version],
      ...metadata
    } = document
    if (!version) throw new Error('Initial document version is missing.')

    // The committed staging record tracks the blob even if the process stops while writing.
    try {
      await this.storage.put(version.id, data)
      await this.database.document.update({
        where: { id: document.id, ownerId, state: 'STAGING' },
        data: { state: 'READY' },
        select: { id: true },
      })
    } catch (error) {
      await this.purge(ownerId, document.id, ['STAGING']).catch(() => {})
      throw error
    }
    return { ...metadata, version }
  }

  async get(ownerId: string, id: string) {
    const document = await this.database.document.findUnique({
      where: { id, ownerId, state: 'READY' },
      select: metadataSelect,
    })
    if (!document) return null
    return withVersion(document)
  }

  async list(
    ownerId: string,
    query: string,
    after?: { createdAt: Date; id: string },
  ) {
    const documents = await this.database.document.findMany({
      where: {
        ownerId,
        state: 'READY',
        title: query
          ? { contains: query.replace(/[\\%_]/gu, '\\$&'), mode: 'insensitive' }
          : undefined,
        OR: after
          ? [
              { createdAt: { lt: after.createdAt } },
              { createdAt: after.createdAt, id: { lt: after.id } },
            ]
          : undefined,
      },
      orderBy: [{ createdAt: 'desc' }, { id: 'desc' }],
      take: documentPageSize + 1,
      select: metadataSelect,
    })
    const page = documents.slice(0, documentPageSize)
    const last = page.at(-1)
    return {
      documents: page.map(withVersion).filter((item) => item !== null),
      nextCursor:
        documents.length > documentPageSize && last
          ? `${last.createdAt.toISOString()}|${last.id}`
          : null,
    }
  }

  async rename(ownerId: string, id: string, title: string) {
    const changed = await this.database.document.updateMany({
      where: { id, ownerId, state: 'READY' },
      data: { title },
    })
    return changed.count === 1 ? this.get(ownerId, id) : null
  }

  async preview(ownerId: string, documentId: string, versionId: string) {
    const version = await this.database.documentVersion.findUnique({
      where: {
        id: versionId,
        documentId,
        document: { ownerId, state: 'READY' },
      },
      select: { extraction: { select: { result: true } } },
    })
    if (!version) return null
    return version.extraction
      ? previewFromSnapshot(version.extraction.result)
      : { status: 'unavailable' as const }
  }

  async content(ownerId: string, documentId: string, versionId: string) {
    const where = {
      id: versionId,
      documentId,
      document: { ownerId, state: 'READY' },
    } as const
    const version = await this.database.documentVersion.findUnique({
      where,
      select: { sizeBytes: true, sha256: true },
    })
    if (!version) return null
    const bytes = await this.storage
      .read(versionId, version.sizeBytes)
      .catch((error: unknown) => {
        if (error instanceof StorageError) return null
        throw error
      })
    if (
      !(await this.database.documentVersion.findUnique({
        where,
        select: { id: true },
      }))
    )
      return null
    if (
      !bytes ||
      bytes.byteLength !== version.sizeBytes ||
      sha256(bytes) !== version.sha256
    ) {
      throw new StorageError()
    }
    return bytes
  }

  async delete(ownerId: string, id: string) {
    return this.purge(ownerId, id, ['READY', 'DELETING'])
  }

  private async purge(ownerId: string, id: string, states: DocumentState[]) {
    const claimed = await this.database.document.updateMany({
      where: { id, ownerId, state: { in: states } },
      data: { state: 'DELETING' },
    })
    if (claimed.count === 0) return false

    const where = { id, ownerId, state: 'DELETING' } as const
    const document = await this.database.document.findUnique({
      where,
      select: { versions: { select: { id: true } } },
    })
    if (document) {
      for (const version of document.versions)
        await this.storage.remove(version.id)
      await this.database.document.deleteMany({ where })
    }
    return true
  }
}
