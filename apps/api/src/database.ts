import { PrismaPg } from '@prisma/adapter-pg'
import { PrismaClient } from './generated/prisma/client.js'

export function prismaCode(error: unknown, code: string) {
  return (
    !!error &&
    typeof error === 'object' &&
    'code' in error &&
    error.code === code
  )
}

export function connectDatabase(databaseUrl: string) {
  return new PrismaClient({
    adapter: new PrismaPg({
      connectionString: databaseUrl,
      connectionTimeoutMillis: 3000,
      statement_timeout: 5000,
      max: 10,
    }),
  })
}

export async function databaseReady(database: PrismaClient) {
  try {
    await Promise.all([
      database.user.findFirst({
        select: { id: true, deletionStartedAt: true, isAdmin: true },
      }),
      database.session.findFirst({ select: { tokenHash: true } }),
      database.document.findFirst({ select: { id: true } }),
      database.libraryLabel.findFirst({ select: { id: true } }),
      database.documentLabel.findFirst({ select: { documentId: true } }),
      database.documentVersion.findFirst({ select: { id: true } }),
      database.documentVersionUpload.findFirst({ select: { sizeBytes: true } }),
      database.documentExtraction.findFirst({ select: { versionId: true } }),
      database.sourceDocument.findFirst({ select: { indexProfile: true } }),
      database.sourcePassage.findFirst({ select: { terms: true } }),
      database.sourceProvenance.findFirst({ select: { id: true } }),
      database.analysisJob.findFirst({ select: { id: true } }),
      database.analysisBatch.findFirst({ select: { id: true } }),
      database.similarityReport.findFirst({ select: { jobId: true } }),
      database.reportShare.findFirst({ select: { id: true } }),
      database.analysisReference.findFirst({ select: { jobId: true } }),
      database.discoveryQuota.findFirst({ select: { provider: true } }),
      database.externalSourceCache.findFirst({ select: { url: true } }),
      database.adminRoleEvent.findFirst({ select: { id: true } }),
      database.maintenanceRun.findFirst({ select: { id: true } }),
      database.workerHeartbeat.findFirst({ select: { service: true } }),
      database.providerObservation.findFirst({ select: { provider: true } }),
    ])
    return true
  } catch {
    return false
  }
}
