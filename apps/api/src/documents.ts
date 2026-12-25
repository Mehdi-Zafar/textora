import { z } from 'zod'
import { lockAccount } from './account-credentials.js'
import {
  documentMediaType,
  previewFromSnapshot,
  type SavedExtraction,
} from './extraction.js'
import type {
  DocumentState,
  Prisma,
  PrismaClient,
} from './generated/prisma/client.js'
import { sha256 } from './hash.js'
import { defaultLimits, reserveCapacity, type AccountLimits } from './quotas.js'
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
  extraction: { select: { status: true } },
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
const metadataSelect = {
  ...documentMetadata,
  versions: latestVersion,
  labels: {
    select: { label: { select: { id: true, kind: true, name: true } } },
    orderBy: [{ kind: 'asc' }, { label: { name: 'asc' } }, { labelId: 'asc' }],
  },
} satisfies Prisma.DocumentSelect

function withVersion({
  versions: [version],
  labels,
  ...metadata
}: Prisma.DocumentGetPayload<{ select: typeof metadataSelect }>) {
  if (!version) return null
  return {
    ...metadata,
    ...(labels.length ? { labels } : {}),
    version: publicVersion(version),
  }
}

function publicVersion<T extends { extraction: { status: string } | null }>({
  extraction,
  ...version
}: T) {
  return { ...version, analysisReady: extraction?.status === 'ready' }
}

export const documentPageSize = 25
export const versionPageSize = 25
type LibraryFilters = {
  q: string
  sort: 'newest' | 'oldest' | 'title'
  folder?: string
  tag?: string
}

function storedVersion(
  mediaType: z.infer<typeof documentMediaType>,
  data: Buffer,
  extraction?: SavedExtraction,
) {
  return {
    mediaType,
    sizeBytes: data.byteLength,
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
  }
}

async function lockDocument(
  tx: Prisma.TransactionClient,
  ownerId: string,
  documentId: string,
) {
  const [row] = await tx.$queryRaw<{ state: DocumentState }[]>`
    SELECT state::text FROM "Document"
    WHERE id = ${documentId}::uuid AND "ownerId" = ${ownerId}::uuid FOR UPDATE
  `
  return row?.state
}

export class DocumentStore {
  constructor(
    private readonly database: PrismaClient,
    private readonly storage: BlobStorage,
    private readonly limits: AccountLimits = defaultLimits,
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
    const initial = storedVersion(mediaType, data, extraction)
    const document = await this.database.$transaction(async (tx) => {
      const owner = await lockAccount(tx, ownerId)
      if (!owner || owner.deletionStartedAt) throw new StorageError()
      await reserveCapacity(tx, ownerId, this.limits, {
        documents: 1,
        storageBytes: data.byteLength,
      })
      return tx.document.create({
        data: {
          ownerId,
          title,
          versions: {
            create: { number: 1, ...initial },
          },
        },
        select: { ...documentMetadata, versions: { select: versionMetadata } },
      })
    })
    const {
      versions: [version],
      ...metadata
    } = document
    if (!version) throw new Error('Initial document version is missing.')

    // The committed staging record tracks the blob even if the process stops while writing.
    try {
      await this.database.$transaction(
        async (tx) => {
          if ((await lockDocument(tx, ownerId, document.id)) !== 'STAGING')
            throw new StorageError()
          await this.storage.put(version.id, data)
          await tx.document.update({
            where: { id: document.id, ownerId, state: 'STAGING' },
            data: { state: 'READY' },
            select: { id: true },
          })
        },
        { timeout: 30_000 },
      )
    } catch (error) {
      await this.purge(ownerId, document.id, ['STAGING']).catch(() => {})
      throw error
    }
    return { ...metadata, version: publicVersion(version) }
  }

  async addVersion(
    ownerId: string,
    documentId: string,
    inputMediaType: unknown,
    bytes: Uint8Array,
    extraction: SavedExtraction,
  ) {
    const mediaType = documentMediaType.parse(inputMediaType)
    if (!validBlobSize(bytes.byteLength))
      throw new RangeError('Invalid document size.')
    const data = Buffer.from(bytes)
    const metadata = storedVersion(mediaType, data, extraction)
    // A committed reservation tracks any blob left behind by an interrupted upload.
    const upload = await this.database.$transaction(async (tx) => {
      const owner = await lockAccount(tx, ownerId)
      if (!owner || owner.deletionStartedAt) return null
      if ((await lockDocument(tx, ownerId, documentId)) !== 'READY') return null
      await reserveCapacity(tx, ownerId, this.limits, {
        storageBytes: data.byteLength,
      })
      return tx.documentVersionUpload.create({
        data: { documentId, sizeBytes: data.byteLength },
        select: { id: true },
      })
    })
    if (!upload) return null

    let published = false
    try {
      const version = await this.database.$transaction(
        async (tx) => {
          if ((await lockDocument(tx, ownerId, documentId)) !== 'READY')
            return null
          const previous = await tx.documentVersion.findFirst({
            where: { documentId },
            orderBy: { number: 'desc' },
            select: { number: true },
          })
          if (!previous) return null
          // The document lock fences deletion and allocates numbers in publication order.
          await this.storage.put(upload.id, data)
          const version = await tx.documentVersion.create({
            data: {
              ...metadata,
              id: upload.id,
              documentId,
              number: previous.number + 1,
            },
            select: versionMetadata,
          })
          await tx.documentVersionUpload.delete({ where: { id: upload.id } })
          return publicVersion(version)
        },
        { timeout: 30_000 },
      )
      published = !!version
      return version
    } finally {
      if (!published)
        await this.discardUpload(ownerId, documentId, upload.id).catch(() => {})
    }
  }

  async discardUpload(ownerId: string, documentId: string, uploadId: string) {
    await this.database.$transaction(
      async (tx) => {
        // A committed version owns the key, including after an ambiguous commit response.
        await lockDocument(tx, ownerId, documentId)
        if (
          await tx.documentVersion.findUnique({
            where: { id: uploadId },
            select: { id: true },
          })
        )
          return
        await this.storage.remove(uploadId)
        await tx.documentVersionUpload.deleteMany({
          where: { id: uploadId, documentId },
        })
      },
      { timeout: 30_000 },
    )
  }

  async version(ownerId: string, documentId: string, versionId: string) {
    const version = await this.database.documentVersion.findUnique({
      where: {
        id: versionId,
        documentId,
        document: { ownerId, state: 'READY' },
      },
      select: versionMetadata,
    })
    return version ? publicVersion(version) : null
  }

  async versions(ownerId: string, documentId: string, before?: number) {
    const document = await this.database.document.findUnique({
      where: { id: documentId, ownerId, state: 'READY' },
      select: {
        versions: {
          where: before === undefined ? {} : { number: { lt: before } },
          orderBy: { number: 'desc' },
          take: versionPageSize + 1,
          select: versionMetadata,
        },
      },
    })
    if (!document) return null
    const page = document.versions.slice(0, versionPageSize)
    return {
      versions: page.map(publicVersion),
      nextCursor:
        document.versions.length > versionPageSize ? page.at(-1)!.number : null,
    }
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
    { q, sort, folder, tag }: LibraryFilters,
    after?: { id: string; createdAt: Date } | { id: string; title: string },
  ) {
    const ascending = sort !== 'newest'
    const direction = ascending ? 'asc' : 'desc'
    const compare = ascending ? 'gt' : 'lt'
    const documents = await this.database.document.findMany({
      where: {
        ownerId,
        state: 'READY',
        versions: { some: {} },
        title: q
          ? { contains: q.replace(/[\\%_]/gu, '\\$&'), mode: 'insensitive' }
          : undefined,
        labels:
          folder === 'unfiled'
            ? { none: { kind: 'folder' } }
            : folder
              ? { some: { labelId: folder, kind: 'folder' } }
              : undefined,
        AND: tag
          ? { labels: { some: { labelId: tag, kind: 'tag' } } }
          : undefined,
        OR: after
          ? 'title' in after
            ? [
                { title: { gt: after.title } },
                { title: after.title, id: { gt: after.id } },
              ]
            : [
                { createdAt: { [compare]: after.createdAt } },
                { createdAt: after.createdAt, id: { [compare]: after.id } },
              ]
          : undefined,
      },
      orderBy: [
        sort === 'title' ? { title: 'asc' } : { createdAt: direction },
        { id: direction },
      ],
      take: documentPageSize + 1,
      select: metadataSelect,
    })
    const page = documents.slice(0, documentPageSize)
    const last = page.at(-1)
    return {
      documents: page.map(withVersion).filter((item) => item !== null),
      nextCursor:
        documents.length > documentPageSize && last
          ? sort === 'title'
            ? last.id
            : `${last.createdAt.toISOString()}|${last.id}`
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

  async purgeAccount(ownerId: string) {
    for (;;) {
      const documents = await this.database.document.findMany({
        where: { ownerId },
        select: { id: true },
        orderBy: { id: 'asc' },
        take: 25,
      })
      if (!documents.length) return
      for (const { id } of documents)
        await this.purge(ownerId, id, ['STAGING', 'READY', 'DELETING'])
    }
  }

  async purge(ownerId: string, id: string, states: DocumentState[]) {
    const claimed = await this.database.document.updateMany({
      where: { id, ownerId, state: { in: states } },
      data: { state: 'DELETING' },
    })
    if (claimed.count === 0) return false

    const where = { id, ownerId, state: 'DELETING' } as const
    const document = await this.database.document.findUnique({
      where,
      select: {
        versions: { select: { id: true } },
        versionUploads: { select: { id: true } },
      },
    })
    if (document) {
      for (const version of [...document.versions, ...document.versionUploads])
        await this.storage.remove(version.id)
      await this.database.$transaction([
        this.database.analysisJob.deleteMany({
          where: { references: { some: { version: { document: where } } } },
        }),
        this.database.document.deleteMany({ where }),
      ])
    }
    return true
  }
}
