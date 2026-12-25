import type { PrismaClient } from './generated/prisma/client.js'

export async function changeAdminAccess(
  database: PrismaClient,
  userId: string,
  grant: boolean,
) {
  return database.$transaction(async (tx) => {
    const changed = await tx.user.updateMany({
      where: { id: userId, isAdmin: !grant, deletionStartedAt: null },
      data: { isAdmin: grant },
    })
    if (!changed.count) return false
    await tx.adminRoleEvent.create({
      data: { action: grant ? 'GRANTED' : 'REVOKED', subjectId: userId },
    })
    return true
  })
}
