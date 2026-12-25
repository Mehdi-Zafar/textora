import { z } from 'zod'
import { connectedSettings, eligiblePhrase } from './connected-settings.js'
import { prismaCode } from './database.js'
import type { Prisma, PrismaClient } from './generated/prisma/client.js'
import { activeJobStates, sourceScope, versionScope } from './local-analysis.js'
import { comparisonSourceId, scoreFilters } from './similarity-score.js'

const selections = z.array(comparisonSourceId).max(20).default([])
export const requestJob = z
  .strictObject({
    documentId: z.uuidv4().transform((id) => id.toLowerCase()),
    versionId: z.uuidv4().transform((id) => id.toLowerCase()),
    sourceIds: selections,
    referenceVersionIds: selections,
    filters: scoreFilters.prefault({}),
    connected: connectedSettings.optional(),
  })
  .refine((input) => {
    const ids = [...input.sourceIds, ...input.referenceVersionIds]
    return (
      (ids.length >= 1 || input.connected !== undefined) &&
      ids.length <= (input.connected ? 15 : 20) &&
      new Set(ids).size === ids.length &&
      !input.referenceVersionIds.includes(input.versionId.toLowerCase()) &&
      input.filters.excludedSourceIds.every((id) => ids.includes(id))
    )
  })
export const jobInclude = {
  references: { select: { versionId: true }, orderBy: { versionId: 'asc' } },
  version: {
    select: {
      number: true,
      mediaType: true,
      document: { select: { id: true, title: true } },
    },
  },
} as const

export async function admit<Result>(
  database: PrismaClient,
  ownerId: string,
  activeJobs: number,
  operation: (tx: Prisma.TransactionClient, slots: number) => Promise<Result>,
) {
  for (let attempt = 0; attempt < 3; attempt++) {
    try {
      return await database.$transaction(
        async (tx) => {
          const active = await tx.analysisJob.count({
            where: { ownerId, state: { in: [...activeJobStates] } },
          })
          return operation(tx, Math.max(0, activeJobs - active))
        },
        { isolationLevel: 'Serializable' },
      )
    } catch (error) {
      if (!prismaCode(error, 'P2034')) throw error
    }
  }
  return 503 as const
}

export function jobStatus(
  job: Prisma.AnalysisJobGetPayload<{ include: typeof jobInclude }>,
) {
  return {
    jobId: job.id,
    versionId: job.versionId,
    documentId: job.version.document.id,
    documentTitle: job.version.document.title,
    versionNumber: job.version.number,
    sourceIds: job.sourceIds,
    referenceVersionIds: job.references.map(({ versionId }) => versionId),
    ...(job.connected ? { connected: true } : {}),
    state: job.state.toLowerCase(),
    processedSources: job.processedSources,
    attempt: job.attempt,
    reason: job.reason,
    createdAt: job.createdAt,
    updatedAt: job.updatedAt,
  }
}

export async function queueJob(
  tx: Prisma.TransactionClient,
  ownerId: string,
  input: z.output<typeof requestJob>,
) {
  const {
    documentId,
    versionId,
    sourceIds,
    referenceVersionIds,
    filters,
    connected,
  } = input
  const version = await tx.documentVersion.findFirst({
    where: { ...versionScope({ ownerId, versionId }), documentId },
    select: {
      extraction: { select: { status: true, result: Boolean(connected) } },
    },
  })
  if (!version) return 404 as const
  if (version.extraction?.status !== 'ready') return 422 as const
  if (connected) {
    const snapshot = z
      .object({
        text: z.string(),
        quotations: z.array(z.tuple([z.number().int(), z.number().int()])),
        bibliography: z.tuple([z.number().int(), z.number().int()]).nullable(),
      })
      .safeParse(version.extraction.result).data
    if (
      !snapshot ||
      !eligiblePhrase(
        snapshot.text,
        connected.phrase,
        snapshot.quotations,
        snapshot.bibliography,
      )
    )
      return 422 as const
  }
  const authorized = await tx.sourceDocument.count({
    where: { id: { in: sourceIds }, ...sourceScope(ownerId) },
  })
  if (authorized !== sourceIds.length) return 404 as const
  const references = await tx.documentVersion.findMany({
    where: {
      id: { in: referenceVersionIds },
      document: { ownerId, state: 'READY' },
    },
    select: { documentId: true, extraction: { select: { status: true } } },
  })
  if (references.length !== referenceVersionIds.length) return 404 as const
  if (
    references.some(
      (ref) =>
        ref.documentId === documentId || ref.extraction?.status !== 'ready',
    )
  ) {
    return 422 as const
  }
  return tx.analysisJob.create({
    data: {
      ownerId,
      versionId,
      sourceIds,
      settings: filters,
      connected,
      references: referenceVersionIds.length
        ? {
            createMany: {
              data: referenceVersionIds.map((versionId) => ({ versionId })),
            },
          }
        : undefined,
    },
    include: jobInclude,
  })
}
