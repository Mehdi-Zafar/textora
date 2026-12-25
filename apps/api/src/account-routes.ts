import { randomBytes } from 'node:crypto'
import express, {
  Router,
  type CookieOptions,
  type RequestHandler,
} from 'express'
import { z } from 'zod'
import {
  accountEmail,
  accountPassword,
  hashPassword,
  lockAccount,
  newPassword,
  recoveryCode,
  verifyPassword,
} from './account-credentials.js'
import { accountExport } from './account-export.js'
import {
  requireOrigin,
  requireSession,
  sessionCookieName,
  sessionUser,
} from './auth.js'
import { DocumentStore } from './documents.js'
import { sendError } from './errors.js'
import type { PrismaClient } from './generated/prisma/client.js'
import { sha256 } from './hash.js'
import { activeJobStates, ownedAnalysis } from './local-analysis.js'
import { accountUsage, defaultLimits, type AccountLimits } from './quotas.js'
import type { BlobStorage } from './storage.js'

const profile = z.strictObject({
  displayName: z
    .string()
    .trim()
    .max(80)
    .refine((value) => !/[\p{Cc}\p{Cs}]/u.test(value)),
  analysisNotifications: z.boolean(),
})
const confirmPassword = z.strictObject({ password: accountPassword })
const passwordChange = confirmPassword.extend({ newPassword })
const passwordReset = z.strictObject({
  email: accountEmail,
  recoveryCode,
  newPassword,
})
const deleteAccount = confirmPassword.extend({
  confirmation: z.literal('DELETE'),
})
const markRead = z.strictObject({
  through: z.iso.datetime().transform((date) => new Date(date)),
})
const settingsSelect = {
  displayName: true,
  analysisNotifications: true,
  recoveryHash: true,
} as const

function settings({
  recoveryHash,
  ...publicSettings
}: {
  displayName: string | null
  analysisNotifications: boolean
  recoveryHash: string | null
}) {
  return { ...publicSettings, recoveryConfigured: recoveryHash !== null }
}

export type AccountPolicy = {
  limits: AccountLimits
  retentionDays?: number | undefined
}

export function accountRoutes(
  database: PrismaClient,
  origin: string,
  cookieOptions: CookieOptions,
  limitAttempts: RequestHandler,
  storage?: BlobStorage,
  { limits, retentionDays }: AccountPolicy = { limits: defaultLimits },
) {
  const router = Router({ strict: true, caseSensitive: true })
  const cookieName = sessionCookieName(origin)
  const authenticated = requireSession(database, cookieName)
  const sameOrigin = requireOrigin(origin)
  const jsonOnly: RequestHandler = (request, response, next) => {
    if (!request.is('application/json')) return sendError(response, 415)
    next()
  }
  const json = [jsonOnly, express.json({ limit: '4kb', inflate: false })]
  const credentialWrite = [sameOrigin, limitAttempts, ...json]
  const account = (id: string) =>
    database.user.findUnique({
      where: { id, deletionStartedAt: null },
      select: { passwordHash: true },
    })

  router.post(
    '/reset-password',
    ...credentialWrite,
    async (request, response) => {
      const input = passwordReset.safeParse(request.body)
      if (!input.success) return sendError(response, 400)
      const { email, recoveryCode, newPassword } = input.data
      const recoveryHash = sha256(recoveryCode)
      const passwordHash = await hashPassword(newPassword)
      const changed = await database.$transaction(async (tx) => {
        const user = await tx.user.updateManyAndReturn({
          where: { email, recoveryHash, deletionStartedAt: null },
          data: { passwordHash, recoveryHash: null },
          select: { id: true },
        })
        if (!user.length) return false
        await tx.session.deleteMany({ where: { userId: user[0]!.id } })
        return true
      })
      if (!changed)
        return sendError(response, 400, {
          code: 'INVALID_RECOVERY',
          message: 'The email and recovery code could not be verified.',
        })
      return response.clearCookie(cookieName, cookieOptions).status(204).end()
    },
  )

  router.get('/account/settings', authenticated, async (_request, response) => {
    const user = await database.user.findUnique({
      where: { id: response.locals.user.id, deletionStartedAt: null },
      select: settingsSelect,
    })
    return user ? response.json(settings(user)) : sendError(response, 401)
  })
  router.patch(
    '/account/settings',
    sameOrigin,
    authenticated,
    ...json,
    async (request, response) => {
      const input = profile.safeParse(request.body)
      if (!input.success) return sendError(response, 400)
      const { displayName, analysisNotifications } = input.data
      const id: string = response.locals.user.id
      const user = await database.$transaction(async (tx) => {
        const locked = await lockAccount(tx, id)
        if (!locked || locked.deletionStartedAt) return null
        const current = await tx.user.findUniqueOrThrow({
          where: { id },
          select: { analysisNotifications: true },
        })
        return tx.user.update({
          where: { id },
          data: {
            displayName: displayName || null,
            analysisNotifications,
            ...(current.analysisNotifications !== analysisNotifications && {
              notificationsSince: analysisNotifications ? new Date() : null,
              notificationsReadAt: null,
            }),
          },
          select: settingsSelect,
        })
      })
      return user ? response.json(settings(user)) : sendError(response, 401)
    },
  )

  router.post(
    '/account/password',
    authenticated,
    ...credentialWrite,
    async (request, response) => {
      const input = passwordChange.safeParse(request.body)
      if (!input.success) return sendError(response, 400)
      const id: string = response.locals.user.id
      const user = await account(id)
      if (
        !user ||
        !(await verifyPassword(user.passwordHash, input.data.password))
      )
        return sendError(response, 401)
      const passwordHash = await hashPassword(input.data.newPassword)
      const changed = await database.$transaction(async (tx) => {
        const result = await tx.user.updateMany({
          where: {
            id,
            passwordHash: user.passwordHash,
            deletionStartedAt: null,
          },
          data: { passwordHash, recoveryHash: null },
        })
        if (!result.count) return false
        await tx.session.deleteMany({ where: { userId: id } })
        return true
      })
      if (!changed) return sendError(response, 401)
      return response.clearCookie(cookieName, cookieOptions).status(204).end()
    },
  )

  router.post(
    '/account/recovery-code',
    authenticated,
    ...credentialWrite,
    async (request, response) => {
      const input = confirmPassword.safeParse(request.body)
      if (!input.success) return sendError(response, 400)
      const id: string = response.locals.user.id
      const user = await account(id)
      if (
        !user ||
        !(await verifyPassword(user.passwordHash, input.data.password))
      )
        return sendError(response, 401)
      const code = randomBytes(32).toString('base64url')
      const changed = await database.user.updateMany({
        where: { id, passwordHash: user.passwordHash, deletionStartedAt: null },
        data: { recoveryHash: sha256(code) },
      })
      return changed.count
        ? response.status(201).json({ code })
        : sendError(response, 401)
    },
  )

  router.get('/account/usage', authenticated, async (_request, response) => {
    const ownerId: string = response.locals.user.id
    const [{ storageBytes, documents, sources }, activeJobs] =
      await Promise.all([
        accountUsage(database, ownerId),
        database.analysisJob.count({
          where: { ownerId, state: { in: [...activeJobStates] } },
        }),
      ])
    response.json({
      storageBytes: { used: storageBytes, limit: limits.storageBytes },
      documents: { used: documents, limit: limits.documents },
      sources: { used: sources, limit: limits.sources },
      activeAnalyses: { used: activeJobs, limit: limits.activeJobs },
      analysisRetentionDays: retentionDays ?? null,
    })
  })

  router.get(
    '/account/export',
    authenticated,
    accountExport(
      database,
      async (request, id) =>
        (await sessionUser(database, request, cookieName))?.id === id,
      storage,
    ),
  )

  router.get(
    '/account/notifications',
    authenticated,
    async (_request, response) => {
      const id: string = response.locals.user.id
      const through = new Date()
      const user = await database.user.findUnique({
        where: { id, deletionStartedAt: null },
        select: {
          analysisNotifications: true,
          notificationsSince: true,
          notificationsReadAt: true,
        },
      })
      if (!user) return sendError(response, 401)
      const jobs =
        user.analysisNotifications && user.notificationsSince
          ? await database.analysisJob.findMany({
              where: {
                ...ownedAnalysis(id),
                state: { in: ['COMPLETE', 'PARTIAL', 'FAILED', 'CANCELED'] },
                updatedAt: { gte: user.notificationsSince, lte: through },
              },
              select: { id: true, state: true, updatedAt: true },
              take: 20,
              orderBy: [{ updatedAt: 'desc' }, { id: 'desc' }],
            })
          : []
      return response.json({
        through,
        notifications: jobs.map(({ id, state, updatedAt }) => ({
          jobId: id,
          state,
          updatedAt,
          unread:
            user.notificationsReadAt === null ||
            updatedAt > user.notificationsReadAt,
        })),
      })
    },
  )
  router.post(
    '/account/notifications/read',
    sameOrigin,
    authenticated,
    ...json,
    async (request, response) => {
      const input = markRead.safeParse(request.body)
      if (!input.success || input.data.through > new Date())
        return sendError(response, 400)
      await database.user.updateMany({
        where: {
          id: response.locals.user.id,
          deletionStartedAt: null,
          analysisNotifications: true,
          OR: [
            { notificationsReadAt: null },
            { notificationsReadAt: { lt: input.data.through } },
          ],
        },
        data: { notificationsReadAt: input.data.through },
      })
      return response.status(204).end()
    },
  )

  router.delete(
    '/account',
    requireSession(database, cookieName, true),
    ...credentialWrite,
    async (request, response) => {
      const input = deleteAccount.safeParse(request.body)
      if (!input.success) return sendError(response, 400)
      const id: string = response.locals.user.id
      const user = await database.user.findUnique({
        where: { id },
        select: { passwordHash: true },
      })
      if (
        !user ||
        !(await verifyPassword(user.passwordHash, input.data.password))
      )
        return sendError(response, 401)
      const claimed = await database.$transaction(async (tx) => {
        const locked = await lockAccount(tx, id)
        if (!locked || locked.passwordHash !== user.passwordHash)
          return 401 as const
        if (!storage && (await tx.document.count({ where: { ownerId: id } })))
          return 503 as const
        if (!locked.deletionStartedAt)
          await tx.user.update({
            where: { id },
            data: { deletionStartedAt: new Date() },
          })
        return null
      })
      if (claimed) return sendError(response, claimed)
      if (storage) await new DocumentStore(database, storage).purgeAccount(id)
      await database.user.deleteMany({
        where: { id, deletionStartedAt: { not: null } },
      })
      return response.clearCookie(cookieName, cookieOptions).status(204).end()
    },
  )
  return router
}
