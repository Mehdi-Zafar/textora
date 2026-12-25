import { hash, verify } from '@node-rs/argon2'
import { z } from 'zod'
import type { Prisma } from './generated/prisma/client.js'

const passwordOptions = {
  // The pinned implementation defaults to Argon2id.
  memoryCost: 19_456,
  timeCost: 2,
  parallelism: 1,
}
export const hashPassword = (password: string | Buffer) =>
  hash(password, passwordOptions)
export const verifyPassword = verify
export const accountEmail = z
  .string()
  .trim()
  .toLowerCase()
  .max(254)
  .pipe(z.email())
export const accountPassword = z
  .string()
  .min(1)
  .max(256)
  .refine((value) => [...value].length <= 128)
export const newPassword = accountPassword.refine(
  (value) => [...value].length >= 15,
)
export const recoveryCode = z
  .string()
  .trim()
  .regex(/^[A-Za-z0-9_-]{43}$/u)

export async function lockAccount(tx: Prisma.TransactionClient, id: string) {
  const [account] = await tx.$queryRaw<
    {
      passwordHash: string
      deletionStartedAt: Date | null
      isAdmin: boolean
    }[]
  >`
    SELECT "passwordHash", "deletionStartedAt", "isAdmin" FROM "User" WHERE id = ${id}::uuid FOR UPDATE
  `
  return account
}
