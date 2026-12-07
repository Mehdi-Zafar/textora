import { PrismaPg } from '@prisma/adapter-pg'
import { PrismaClient } from './generated/prisma/client.js'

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
      database.user.findFirst({ select: { id: true } }),
      database.session.findFirst({ select: { tokenHash: true } }),
      database.document.findFirst({ select: { id: true } }),
      database.documentVersion.findFirst({ select: { id: true } }),
      database.documentExtraction.findFirst({ select: { versionId: true } }),
    ])
    return true
  } catch {
    return false
  }
}
