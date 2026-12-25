import type { Prisma } from './generated/prisma/client.js'

export type AccountLimits = {
  storageBytes: number
  documents: number
  sources: number
  activeJobs: number
}
export const defaultLimits: AccountLimits = {
  storageBytes: 1024 * 1024 * 1024,
  documents: 1000,
  sources: 500,
  activeJobs: 10,
}

const limitErrors = {
  storageBytes: {
    code: 'STORAGE_LIMIT_REACHED',
    message: 'This upload would exceed the storage available to the account.',
  },
  documents: {
    code: 'DOCUMENT_LIMIT_REACHED',
    message: 'The account has reached its document limit.',
  },
  sources: {
    code: 'SOURCE_LIMIT_REACHED',
    message: 'The account has reached its private source limit.',
  },
} as const
type StoredResource = keyof typeof limitErrors

export class LimitError extends Error {
  readonly details: { code: string; message: string }
  constructor(resource: StoredResource) {
    super('An account limit was reached.')
    this.details = limitErrors[resource]
  }
}

// Uploads and deletions in progress count until their files are settled.
export async function accountUsage(
  database: Pick<Prisma.TransactionClient, '$queryRaw'>,
  ownerId: string,
) {
  const [usage] = await database.$queryRaw<Record<StoredResource, number>[]>`
    SELECT
      (SELECT count(*)::int FROM "Document" WHERE "ownerId" = ${ownerId}::uuid) AS documents,
      (SELECT count(*)::int FROM "SourceDocument" WHERE "ownerId" = ${ownerId}::uuid) AS sources,
      (
        SELECT coalesce(sum(stored."sizeBytes"), 0)::float8 FROM (
          SELECT "documentId", "sizeBytes" FROM "DocumentVersion"
          UNION ALL
          SELECT "documentId", "sizeBytes" FROM "DocumentVersionUpload"
        ) stored
        JOIN "Document" document ON document.id = stored."documentId"
        WHERE document."ownerId" = ${ownerId}::uuid
      ) AS "storageBytes"
  `
  if (!usage) throw new Error('Account usage is unavailable.')
  return usage
}

// Call while holding the account lock so concurrent writes see each other's reservations.
export async function reserveCapacity(
  tx: Prisma.TransactionClient,
  ownerId: string,
  limits: AccountLimits,
  added: Partial<Record<StoredResource, number>>,
) {
  const usage = await accountUsage(tx, ownerId)
  for (const resource of ['documents', 'sources', 'storageBytes'] as const) {
    const amount = added[resource]
    if (amount && usage[resource] + amount > limits[resource])
      throw new LimitError(resource)
  }
}
