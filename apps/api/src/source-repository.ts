import { z } from 'zod'
import { lockAccount } from './account-credentials.js'
import { documentTitle } from './documents.js'
import { documentMediaType } from './extraction.js'
import { Prisma, type PrismaClient } from './generated/prisma/client.js'
import { sha256 } from './hash.js'
import { defaultLimits, reserveCapacity, type AccountLimits } from './quotas.js'

const maxTextLength = 2_000_000
const maxPassages = 100_000
const pageSize = 100
// Keep bulk inserts under PostgreSQL's parameter limit even for the longest accepted input.
const passageBatchSize = 5_000
const profile = z.string().regex(/^[A-Za-z0-9][A-Za-z0-9_.-]{0,63}$/)
const offset = z.number().int().min(0).max(maxTextLength)
const metadata = { title: documentTitle, license: documentTitle.optional() }
const sourceInput = z.strictObject({
  text: z
    .string()
    .min(1)
    .max(maxTextLength)
    .refine(
      (value) =>
        /\S/u.test(value) && !value.includes('\0') && !/\p{Cs}/u.test(value),
    ),
  extractionProfile: profile,
  segmentationProfile: profile,
  passages: z
    .array(z.tuple([offset, offset]))
    .min(1)
    .max(maxPassages),
  provenance: z.discriminatedUnion('origin', [
    z.strictObject({
      ...metadata,
      origin: z.literal('LOCAL_FILE'),
      mediaType: documentMediaType,
      fileSha256: z.string().regex(/^[a-f0-9]{64}$/),
    }),
    z.strictObject({ ...metadata, origin: z.literal('PASTED_TEXT') }),
  ]),
})

const sourceMetadata = {
  id: true,
  textSha256: true,
  extractionProfile: true,
  segmentationProfile: true,
  createdAt: true,
} as const
const provenanceFields = {
  id: true,
  origin: true,
  title: true,
  mediaType: true,
  fileSha256: true,
  license: true,
  createdAt: true,
} as const

function documentPassages(text: string, spans: [number, number][]) {
  let previousStart = -1
  let previousEnd = -1
  const splitsPair = (position: number) => {
    const unit = text.charCodeAt(position)
    return unit >= 0xdc00 && unit <= 0xdfff
  }
  return spans.map(([startUtf16, endUtf16], ordinal) => {
    if (
      startUtf16 >= endUtf16 ||
      endUtf16 > text.length ||
      splitsPair(startUtf16) ||
      splitsPair(endUtf16) ||
      startUtf16 < previousStart ||
      (startUtf16 === previousStart && endUtf16 <= previousEnd)
    ) {
      throw new RangeError('Invalid source passage ranges.')
    }
    previousStart = startUtf16
    previousEnd = endUtf16
    return { ordinal, startUtf16, endUtf16 }
  })
}

export class SourceRepository {
  constructor(
    private readonly database: PrismaClient,
    private readonly limits: AccountLimits = defaultLimits,
  ) {}

  // Called by trusted server code after the owner explicitly authorizes the prepared source.
  async create(ownerId: string, input: z.input<typeof sourceInput>) {
    const {
      text,
      extractionProfile,
      segmentationProfile,
      passages,
      provenance,
    } = sourceInput.parse(input)
    const ranges = documentPassages(text, passages)
    const identity = {
      ownerId,
      textSha256: sha256(text),
      extractionProfile,
      segmentationProfile,
    }
    const origin = {
      origin: provenance.origin,
      title: provenance.title,
      mediaType:
        provenance.origin === 'LOCAL_FILE'
          ? provenance.mediaType
          : 'text/plain',
      fileSha256:
        provenance.origin === 'LOCAL_FILE' ? provenance.fileSha256 : null,
      license: provenance.license ?? null,
    }
    const originData = {
      ...origin,
      fingerprint: sha256(JSON.stringify(origin)),
    }

    const key = {
      ownerId_textSha256_extractionProfile_segmentationProfile: identity,
    }
    try {
      const source = await this.database.$transaction(
        async (transaction) => {
          await lockAccount(transaction, ownerId)
          // Importing the same text again reuses its source, even at the limit.
          if (
            !(await transaction.sourceDocument.findUnique({
              where: key,
              select: { id: true },
            }))
          )
            await reserveCapacity(transaction, ownerId, this.limits, {
              sources: 1,
            })
          const created = await transaction.sourceDocument.create({
            data: { ...identity, text, provenance: { create: originData } },
            select: sourceMetadata,
          })
          for (
            let index = 0;
            index < ranges.length;
            index += passageBatchSize
          ) {
            await transaction.sourcePassage.createMany({
              data: ranges
                .slice(index, index + passageBatchSize)
                .map((range) => ({ ...range, sourceId: created.id })),
            })
          }
          return created
        },
        { timeout: 15_000 },
      )
      return { source, created: true }
    } catch (error) {
      if (!(
        error instanceof Prisma.PrismaClientKnownRequestError &&
        error.code === 'P2002'
      ))
        throw error
      const existing = await this.database.sourceDocument.findUnique({
        where: key,
        select: { text: true },
      })
      if (existing?.text !== text) throw error
      const source = await this.database.sourceDocument.update({
        where: key,
        data: {
          provenance: {
            createMany: { data: [originData], skipDuplicates: true },
          },
        },
        select: sourceMetadata,
      })
      return { source, created: false }
    }
  }

  async delete(ownerId: string, sourceId: string) {
    return this.database.$transaction(
      async (tx) => {
        const removed = await tx.sourceDocument.deleteMany({
          where: { id: sourceId, ownerId },
        })
        if (!removed.count) return false
        // Analyses that used the source follow it, as they do for document references.
        await tx.analysisJob.deleteMany({
          where: { ownerId, sourceIds: { has: sourceId } },
        })
        return true
      },
      { timeout: 15_000 },
    )
  }

  get(ownerId: string, sourceId: string) {
    return this.database.sourceDocument.findUnique({
      where: { id: sourceId, ownerId },
      select: { ...sourceMetadata, text: true },
    })
  }

  async getPassages(ownerId: string, sourceId: string, after = -1) {
    const source = await this.database.sourceDocument.findUnique({
      where: { id: sourceId, ownerId },
      select: {
        passages: {
          where: { ordinal: { gt: after } },
          orderBy: { ordinal: 'asc' },
          take: pageSize + 1,
          select: { ordinal: true, startUtf16: true, endUtf16: true },
        },
      },
    })
    if (!source) return null
    const passages = source.passages.slice(0, pageSize)
    return {
      passages,
      nextCursor:
        source.passages.length > pageSize
          ? (passages.at(-1)?.ordinal ?? null)
          : null,
    }
  }

  async getProvenance(ownerId: string, sourceId: string, after?: string) {
    const source = await this.database.sourceDocument.findUnique({
      where: { id: sourceId, ownerId },
      select: {
        provenance: {
          where: after ? { id: { gt: after } } : undefined,
          orderBy: { id: 'asc' },
          take: pageSize + 1,
          select: provenanceFields,
        },
      },
    })
    if (!source) return null
    const provenance = source.provenance.slice(0, pageSize)
    return {
      provenance,
      nextCursor:
        source.provenance.length > pageSize
          ? (provenance.at(-1)?.id ?? null)
          : null,
    }
  }
}
