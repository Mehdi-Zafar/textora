import type { PrismaClient } from './generated/prisma/client.js'

const day = 86_400_000

export type Quota = (
  provider: string,
  ceiling: number,
  charge: number,
) => Promise<((actual: number, delayMs: number) => Promise<void>) | undefined>

export function discoveryQuota(database: PrismaClient, now = Date.now): Quota {
  return async (provider, ceiling, charge) => {
    const started = now()
    const time = new Date(started)
    const windowEnd = new Date(started + day)
    await database.discoveryQuota.createMany({
      data: { provider, spent: 0, windowEnd, nextAt: time },
      skipDuplicates: true,
    })
    await database.discoveryQuota.updateMany({
      where: { provider, windowEnd: { lte: time }, nextAt: { lte: time } },
      data: { spent: 0, windowEnd },
    })
    const lease = new Date(now() + 25_000)
    const reservation = await database.discoveryQuota.updateMany({
      where: {
        provider,
        nextAt: { lte: time },
        spent: { lte: ceiling - charge },
      },
      data: { spent: { increment: charge }, nextAt: lease },
    })
    if (!reservation.count) return undefined
    return async (actual, delayMs) => {
      await database.discoveryQuota.updateMany({
        where: { provider, nextAt: lease },
        data: {
          spent: { increment: actual - charge },
          nextAt: new Date(now() + Math.max(1000, delayMs)),
        },
      })
    }
  }
}
