import { randomBytes } from 'node:crypto'
import { parseCookie } from 'cookie'
import express, {
  Router,
  type Request,
  type RequestHandler,
  type Response,
} from 'express'
import { rateLimit } from 'express-rate-limit'
import { z } from 'zod'
import {
  accountEmail,
  accountPassword,
  hashPassword,
  lockAccount,
  newPassword,
  verifyPassword,
} from './account-credentials.js'
import { accountRoutes, type AccountPolicy } from './account-routes.js'
import { sendError } from './errors.js'
import { Prisma, type PrismaClient } from './generated/prisma/client.js'
import { sha256 } from './hash.js'
import type { BlobStorage } from './storage.js'
const sessionLifetime = 7 * 24 * 60 * 60 * 1000
const sessionSelect = {
  id: true,
  email: true,
  deletionStartedAt: true,
  isAdmin: true,
} as const
type SessionLocals = {
  user: { id: string; email: string; deletionPending?: true; admin?: true }
}

function publicUser(user: {
  id: string
  email: string
  deletionStartedAt: Date | null
  isAdmin: boolean
}) {
  return {
    id: user.id,
    email: user.email,
    ...(user.deletionStartedAt && { deletionPending: true as const }),
    ...(user.isAdmin && !user.deletionStartedAt && { admin: true as const }),
  }
}

export function sessionCookieName(origin: string) {
  return origin.startsWith('https:')
    ? '__Host-textora_session'
    : 'textora_session'
}

export function requireOrigin(origin: string): RequestHandler {
  return (request, response, next) => {
    if (request.get('Origin') !== origin) {
      sendError(response, 403)
      return
    }
    next()
  }
}

const credentials = z.strictObject({
  email: accountEmail,
  password: accountPassword,
})
const registration = credentials.extend({ password: newPassword })

function sessionHash(request: Request, cookieName: string) {
  const token = parseCookie(request.headers.cookie ?? '')[cookieName]
  return token && /^[A-Za-z0-9_-]{43}$/.test(token) ? sha256(token) : undefined
}

export async function sessionUser(
  database: PrismaClient,
  request: Request,
  cookieName: string,
  allowPendingDeletion = false,
) {
  const tokenHash = sessionHash(request, cookieName)
  if (!tokenHash) return null
  const session = await database.session.findUnique({
    where: { tokenHash, expiresAt: { gt: new Date() } },
    select: { user: { select: sessionSelect } },
  })
  return session && (allowPendingDeletion || !session.user.deletionStartedAt)
    ? publicUser(session.user)
    : null
}

export function requireSession(
  database: PrismaClient,
  cookieName: string,
  allowPendingDeletion = false,
): RequestHandler {
  return async (request, response, next) => {
    const user = await sessionUser(
      database,
      request,
      cookieName,
      allowPendingDeletion,
    )
    if (!user) {
      sendError(response, 401)
      return
    }
    response.locals.user = user
    next()
  }
}

export async function authRoutes(
  database: PrismaClient | undefined,
  origin: string,
  storage?: BlobStorage,
  policy?: AccountPolicy,
) {
  const router = Router({ caseSensitive: true, strict: true })
  if (!database) {
    const unavailable: RequestHandler = (_request, response) =>
      sendError(response, 503)
    router.post(['/register', '/login', '/logout', '/logout-all'], unavailable)
    router.get('/me', unavailable)
    router.use('/account', unavailable)
    router.post('/reset-password', unavailable)
    return router
  }

  const secure = origin.startsWith('https:')
  const cookieName = sessionCookieName(origin)
  const cookieOptions = {
    httpOnly: true,
    secure,
    sameSite: 'lax',
    path: '/',
  } as const
  const dummyHash = await hashPassword(randomBytes(32))
  const authenticated = requireSession(database, cookieName)
  const sameOrigin = requireOrigin(origin)
  const jsonOnly: RequestHandler = (request, response, next) => {
    if (!request.is('application/json')) {
      sendError(response, 415)
      return
    }
    next()
  }
  const credentialLimit = () =>
    rateLimit({
      windowMs: 15 * 60 * 1000,
      limit: 20,
      standardHeaders: 'draft-8',
      legacyHeaders: false,
      validate: { xForwardedForHeader: false, forwardedHeader: false },
      handler: (_request, response) => sendError(response, 429),
    })
  const credentialRequest = [
    sameOrigin,
    credentialLimit(),
    jsonOnly,
    express.json({ limit: '4kb', inflate: false }),
  ]

  router.post('/register', ...credentialRequest, async (request, response) => {
    const parsed = registration.safeParse(request.body)
    if (!parsed.success) {
      sendError(response, 400)
      return
    }
    const { email, password } = parsed.data
    const passwordHash = await hashPassword(password)
    try {
      await database.user.create({
        data: { email, passwordHash },
        select: { id: true },
      })
    } catch (error) {
      if (!(
        error instanceof Prisma.PrismaClientKnownRequestError &&
        error.code === 'P2002'
      )) {
        throw error
      }
    }
    response.status(202).end()
  })

  router.post('/login', ...credentialRequest, async (request, response) => {
    const parsed = credentials.safeParse(request.body)
    if (!parsed.success) {
      sendError(response, 400)
      return
    }
    const { email, password } = parsed.data
    const user = await database.user.findUnique({
      where: { email },
      select: { ...sessionSelect, passwordHash: true },
    })
    const matches = await verifyPassword(
      user?.passwordHash ?? dummyHash,
      password,
    )
    if (!user || !matches) {
      sendError(response, 401)
      return
    }

    const token = randomBytes(32).toString('base64url')
    const previous = sessionHash(request, cookieName)
    const now = new Date()
    const current = await database.$transaction(async (tx) => {
      const locked = await lockAccount(tx, user.id)
      if (!locked || locked.passwordHash !== user.passwordHash) return null
      await tx.session.deleteMany({
        where: {
          OR: [
            ...(previous ? [{ tokenHash: previous }] : []),
            { userId: user.id, expiresAt: { lte: now } },
          ],
        },
      })
      await tx.session.create({
        data: {
          tokenHash: sha256(token),
          userId: user.id,
          expiresAt: new Date(now.getTime() + sessionLifetime),
        },
      })
      return publicUser({
        ...user,
        deletionStartedAt: locked.deletionStartedAt,
        isAdmin: locked.isAdmin,
      })
    })
    if (!current) return sendError(response, 401)

    response.cookie(cookieName, token, {
      ...cookieOptions,
      maxAge: sessionLifetime,
    })
    response.json({ user: current })
  })

  router.get(
    '/me',
    requireSession(database, cookieName, true),
    (_request, response: Response<unknown, SessionLocals>) => {
      response.json({ user: response.locals.user })
    },
  )

  router.use(
    accountRoutes(
      database,
      origin,
      cookieOptions,
      credentialLimit(),
      storage,
      policy,
    ),
  )

  router.post('/logout', sameOrigin, async (request, response) => {
    const tokenHash = sessionHash(request, cookieName)
    if (tokenHash) await database.session.deleteMany({ where: { tokenHash } })
    response.clearCookie(cookieName, cookieOptions).status(204).end()
  })

  router.post(
    '/logout-all',
    sameOrigin,
    authenticated,
    async (_request, response) => {
      await database.session.deleteMany({
        where: { userId: response.locals.user.id },
      })
      response.clearCookie(cookieName, cookieOptions).status(204).end()
    },
  )

  return router
}
