import { Buffer } from 'node:buffer'
import { sha256 } from './hash.js'

export function publicationYear(value: unknown) {
  if (typeof value !== 'string' && typeof value !== 'number') return
  const year = Number(value)
  if (Number.isInteger(year) && year >= 1 && year <= 9999) return year
}

export async function readProviderJson(response: Response) {
  const type = response.headers.get('content-type')?.split(';')[0]?.trim()
  if (
    !response.body ||
    type !== 'application/json' ||
    Number(response.headers.get('content-length')) > 1_048_576
  ) {
    void response.body?.cancel().catch(() => undefined)
    throw new Error('Invalid metadata response.')
  }
  const chunks: Uint8Array[] = []
  let size = 0
  for await (const chunk of response.body) {
    size += chunk.byteLength
    if (size > 1_048_576) throw new Error('Metadata limit.')
    chunks.push(chunk)
  }
  const body = Buffer.concat(chunks, size)
  return {
    value: JSON.parse(
      new TextDecoder('utf-8', { fatal: true }).decode(body),
    ) as unknown,
    responseSha256: sha256(body),
  }
}

export function metadataText(value: unknown, limit = 512) {
  if (typeof value !== 'string') return undefined
  return (
    value
      .replace(/<[^<>]*>/gu, '')
      .replace(/[\s\p{C}]+/gu, ' ')
      .trim()
      .slice(0, limit)
      .replace(/\p{Cs}/gu, '\ufffd') || undefined
  )
}

export function metadataUrl(value: unknown) {
  if (typeof value !== 'string' || value.length > 2048) return undefined
  const url = URL.parse(value)
  if (
    !url ||
    !['https:', 'http:'].includes(url.protocol) ||
    url.username ||
    url.password
  )
    return undefined
  url.hash = ''
  return url.href
}

export function retryDelay(headers: Headers) {
  const value = headers.get('retry-after')
  if (!value) return 0
  const delay = /^\d+$/u.test(value)
    ? Number(value) * 1000
    : Date.parse(value) - Date.now()
  return Number.isSafeInteger(delay)
    ? Math.max(0, Math.min(86_400_000, delay))
    : 0
}
