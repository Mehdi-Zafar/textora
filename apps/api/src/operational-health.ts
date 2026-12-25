import type { PrismaClient } from './generated/prisma/client.js'

export const analysisWorkerService = 'analysis'
export const providerIds = [
  'crossref',
  'openalex',
  'europe-pmc',
  'searxng',
] as const
export const providerOutcomes = [
  'complete',
  'partial',
  'unresolved',
  'limited',
  'unavailable',
  'timed-out',
] as const
type ProviderOutcome = (typeof providerOutcomes)[number]

export async function writeWorkerHeartbeat(
  database: PrismaClient,
  redisReady: boolean,
  dispatched: boolean,
) {
  await database.$executeRaw`
    INSERT INTO "WorkerHeartbeat" ("service", "redisReady", "dispatched")
    VALUES (${analysisWorkerService}, ${redisReady}, ${dispatched})
    ON CONFLICT ("service") DO UPDATE
    SET "observedAt" = CURRENT_TIMESTAMP,
        "redisReady" = EXCLUDED."redisReady", "dispatched" = EXCLUDED."dispatched"
  `
}

export function providerObserver(database: PrismaClient) {
  const allowedProviders = new Set<string>(providerIds)
  const allowedOutcomes = new Set<string>(providerOutcomes)
  return (provider: string, status: string) => {
    if (!allowedProviders.has(provider) || !allowedOutcomes.has(status)) return
    // Telemetry carries no request input and does not delay provider results.
    return database.$executeRaw`
      INSERT INTO "ProviderObservation" ("provider", "status")
      VALUES (${provider}, ${status})
      ON CONFLICT ("provider") DO UPDATE
      SET "status" = EXCLUDED."status", "observedAt" = CURRENT_TIMESTAMP
    `.catch(() => {})
  }
}

export function observedOutcome(status: string): ProviderOutcome | undefined {
  return providerOutcomes.find((outcome) => outcome === status)
}
