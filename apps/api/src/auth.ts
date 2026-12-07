import { createHash, randomBytes } from 'node:crypto'
import { hash, verify } from '@node-rs/argon2'
import { parseCookie } from 'cookie'
import express, {
  Router,
  type Request,
  type RequestHandler,
  type Response,
} from 'express'
import { rateLimit } from 'express-rate-limit'
import { z } from 'zod'
import { sendError } from './errors.js'
import { Prisma, type PrismaClient } from './generated/prisma/client.js'

const passwordOptions = {
  // The pinned implementation defaults to Argon2id.
  memoryCost: 19_456,
  timeCost: 2,
  parallelism: 1,
}
const sessionLifetime = 7 * 24 * 60 * 60 * 1000
const publicUser = { id: true, email: true } as const
type SessionLocals = { user: { id: string; email: string } }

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
  email: z.string().trim().toLowerCase().max(254).pipe(z.email()),
  password: z
    .string()
    .min(1)
    .max(256)
    .refine((value) => [...value].length <= 128),
})
const registration = credentials.extend({
  password: credentials.shape.password.refine(
    (value) => [...value].length >= 15,
  ),
})

function digest(token: string) {
  return createHash('sha256').update(token).digest('hex')
}

function sessionHash(request: Request, cookieName: string) {
  const token = parseCookie(request.headers.cookie ?? '')[cookieName]
  return token && /^[A-Za-z0-9_-]{43}$/.test(token) ? digest(token) : undefined
}

export function requireSession(
  database: PrismaClient,
  cookieName: string,
): RequestHandler {
  return async (request, response, next) => {
    const tokenHash = sessionHash(request, cookieName)
    const session = tokenHash
      ? await database.session.findUnique({
          where: { tokenHash, expiresAt: { gt: new Date() } },
          select: { user: { select: publicUser } },
        })
      : null
    if (!session) {
      sendError(response, 401)
      return
    }
    response.locals.user = session.user
    next()
  }
}

export async function authRoutes(
  database: PrismaClient | undefined,
  origin: string,
) {
  const router = Router({ caseSensitive: true, strict: true })
  if (!database) {
    const unavailable: RequestHandler = (_request, response) =>
      sendError(response, 503)
    router.post(['/register', '/login', '/logout', '/logout-all'], unavailable)
    router.get('/me', unavailable)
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
  const dummyHash = await hash(randomBytes(32), passwordOptions)
  const authenticated = requireSession(database, cookieName)
  const sameOrigin = requireOrigin(origin)
  const jsonOnly: RequestHandler = (request, response, next) => {
    if (!request.is('application/json')) {
      sendError(response, 415)
      return
    }
    next()
  }
  const limitAttempts = rateLimit({
    windowMs: 15 * 60 * 1000,
    limit: 20,
    standardHeaders: 'draft-8',
    legacyHeaders: false,
    validate: { xForwardedForHeader: false, forwardedHeader: false },
    handler: (_request, response) => sendError(response, 429),
  })
  const credentialRequest = [
    sameOrigin,
    limitAttempts,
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
    const passwordHash = await hash(password, passwordOptions)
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
      select: { ...publicUser, passwordHash: true },
    })
    const matches = await verify(user?.passwordHash ?? dummyHash, password)
    if (!user || !matches) {
      sendError(response, 401)
      return
    }

    const token = randomBytes(32).toString('base64url')
    const previous = sessionHash(request, cookieName)
    const now = new Date()
    await database.$transaction([
      database.session.deleteMany({
        where: {
          OR: [
            ...(previous ? [{ tokenHash: previous }] : []),
            { userId: user.id, expiresAt: { lte: now } },
          ],
        },
      }),
      database.session.create({
        data: {
          tokenHash: digest(token),
          userId: user.id,
          expiresAt: new Date(now.getTime() + sessionLifetime),
        },
      }),
    ])

    response.cookie(cookieName, token, {
      ...cookieOptions,
      maxAge: sessionLifetime,
    })
    response.json({ user: { id: user.id, email: user.email } })
  })

  router.get(
    '/me',
    authenticated,
    (_request, response: Response<unknown, SessionLocals>) => {
      response.json({ user: response.locals.user })
    },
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
