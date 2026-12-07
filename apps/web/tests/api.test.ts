import { expect, test, vi } from 'vitest'
import { normalizeApiBase } from '../src/api-base'
import { createApiClient } from '../src/api'

test('accepts a same-origin prefix and rejects alternate origins or path escapes', () => {
  expect(normalizeApiBase()).toBe('/api')
  expect(normalizeApiBase('/gateway/textora/')).toBe('/gateway/textora')
  for (const base of [
    'https://example.invalid',
    '//example.invalid/api',
    '/api/../other',
    '/api?x=1',
  ]) {
    expect(() => normalizeApiBase(base)).toThrow('same-origin path')
  }
})

test('validates a real readiness payload and rejects unexpected successful content', async () => {
  const fetcher = vi
    .fn<typeof fetch>()
    .mockResolvedValueOnce(Response.json({ status: 'ready' }))
    .mockResolvedValueOnce(new Response('<html>'))
  const client = createApiClient('/api', fetcher)
  await expect(client.readiness()).resolves.toEqual({ status: 'ready' })
  await expect(client.readiness()).rejects.toMatchObject({
    code: 'INVALID_RESPONSE',
  })
})

test('retains safe API error codes and request IDs without using raw server messages', async () => {
  const requestId = 'dd2fcda1-bd41-4736-9ca0-2e1639c2daf6'
  const failingResponse = Response.json(
    {
      error: {
        code: 'SERVICE_UNAVAILABLE',
        message: 'internal detail',
        requestId,
      },
    },
    { status: 503 },
  )
  const fetcher = vi.fn<typeof fetch>().mockResolvedValue(failingResponse)
  await expect(
    createApiClient('/api', fetcher).readiness(),
  ).rejects.toMatchObject({
    code: 'SERVICE_UNAVAILABLE',
    message: 'SERVICE_UNAVAILABLE',
    requestId,
    status: 503,
  })
})

test('recognizes only a 401 as a missing session and validates successful account data', async () => {
  const fetcher = vi
    .fn<typeof fetch>()
    .mockResolvedValueOnce(new Response(null, { status: 401 }))
    .mockResolvedValueOnce(new Response(null, { status: 503 }))
    .mockResolvedValueOnce(
      Response.json({ user: { id: 1, email: 'reader@example.test' } }),
    )
  const api = createApiClient('/api', fetcher)

  await expect(api.session()).resolves.toBeNull()
  await expect(api.session()).rejects.toMatchObject({ status: 503 })
  await expect(api.session()).rejects.toMatchObject({
    code: 'INVALID_RESPONSE',
  })
  expect(fetcher).toHaveBeenCalledWith(
    '/api/v1/auth/me',
    expect.objectContaining({ cache: 'no-store', credentials: 'same-origin' }),
  )
})

test('checks empty registration and logout success responses against the contract', async () => {
  const fetcher = vi
    .fn<typeof fetch>()
    .mockResolvedValueOnce(new Response(null, { status: 202 }))
    .mockResolvedValueOnce(new Response(null, { status: 204 }))
    .mockResolvedValueOnce(Response.json({ unexpected: true }))
  const api = createApiClient('/api', fetcher)
  await expect(
    api.register({
      email: 'reader@example.test',
      password: 'irrelevant fixture',
    }),
  ).resolves.toBeUndefined()
  await expect(api.signOut()).resolves.toBeUndefined()
  await expect(api.signOut()).rejects.toMatchObject({
    code: 'INVALID_RESPONSE',
  })
})
