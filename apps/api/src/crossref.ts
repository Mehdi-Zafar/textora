import { Buffer } from 'node:buffer'
import { performance } from 'node:perf_hooks'
import { z } from 'zod'
import type { DiscoveryProvider, MetadataCandidate } from './discovery.js'
import { doiPath, normalizeDoi } from './doi.js'
import { sha256 } from './hash.js'

const api = 'https://api.crossref.org/v1/works/'
const bytesLimit = 1024 * 1024
const timeoutMs = 8_000
const defaultIntervalMs = 1_000
const defaultBackoffMs = 60_000

const responseSchema = z.object({
  status: z.literal('ok'),
  'message-type': z.literal('work'),
  message: z.object({
    DOI: z.string(),
    title: z.unknown().optional(),
    author: z.unknown().optional(),
    published: z.unknown().optional(),
    'published-print': z.unknown().optional(),
    'published-online': z.unknown().optional(),
    issued: z.unknown().optional(),
    license: z.unknown().optional(),
    link: z.unknown().optional(),
  }),
})
const authorSchema = z.object({
  given: z.unknown().optional(),
  family: z.unknown().optional(),
  name: z.unknown().optional(),
})
const licenseSchema = z.object({ URL: z.unknown() })
const linkSchema = z.object({ URL: z.unknown(), 'content-type': z.unknown() })
const dateSchema = z.object({ 'date-parts': z.array(z.array(z.unknown())) })

function plainText(value: unknown, maxLength: number): string | undefined {
  if (typeof value !== 'string') return undefined
  return (
    value
      .replace(/<[^<>]*>/gu, '')
      .replace(/[\s\p{Cc}]+/gu, ' ')
      .trim()
      .slice(0, maxLength)
      .replace(/\p{Cs}/gu, '\ufffd') || undefined
  )
}

function recordedUrl(value: unknown): string | undefined {
  if (typeof value !== 'string' || value.length > 2048) return undefined
  const url = URL.parse(value)
  if (
    url &&
    ['http:', 'https:'].includes(url.protocol) &&
    !url.username &&
    !url.password
  )
    return url.href
}

function publicationYear(value: unknown) {
  const parsed = dateSchema.safeParse(value)
  const year = parsed.data?.['date-parts'][0]?.[0]
  if (
    typeof year === 'number' &&
    Number.isInteger(year) &&
    year >= 1 &&
    year <= 9999
  )
    return year
}

function authors(value: unknown) {
  if (!Array.isArray(value)) return []
  return value.slice(0, 50).map((entry: unknown) => {
    const { data } = authorSchema.safeParse(entry)
    const family = plainText(data?.family, 120)
    const group = plainText(data?.name, 240)
    const personalName = [plainText(data?.given, 120), family]
      .filter(Boolean)
      .join(' ')
    return { display: group ?? personalName, key: group ?? family }
  })
}

function licenses(value: unknown): string[] {
  if (!Array.isArray(value)) return []
  const urls = value.slice(0, 20).flatMap((entry: unknown) => {
    const url = recordedUrl(licenseSchema.safeParse(entry).data?.URL)
    return url ? [url] : []
  })
  return [...new Set(urls)]
}

function fullTextLink(value: unknown): string | undefined {
  if (!Array.isArray(value)) return undefined
  for (const entry of value.slice(0, 20)) {
    const { data } = linkSchema.safeParse(entry)
    if (
      !data ||
      !['application/pdf', 'application/xml', 'text/plain'].some(
        (type) => type === data['content-type'],
      )
    )
      continue
    const url = recordedUrl(data.URL)
    if (url?.startsWith('https:')) return url
  }
}

function normalizeRecord(
  body: Buffer,
  doi: string,
  metadataUrl: string,
): MetadataCandidate | undefined {
  const decoded: unknown = JSON.parse(
    new TextDecoder('utf-8', { fatal: true }).decode(body),
  )
  const { data } = responseSchema.safeParse(decoded)
  const work = data?.message
  if (!work || normalizeDoi(work.DOI) !== doi) return undefined
  const names = authors(work.author)
  const authorNames = names.flatMap(({ key }) => (key ? [key] : []))

  return {
    title: Array.isArray(work.title)
      ? work.title
          .slice(0, 10)
          .map((value: unknown) => plainText(value, 512))
          .find(Boolean)
      : undefined,
    authors: names.map(({ display }) => display).filter(Boolean),
    ...(Array.isArray(work.author) &&
    authorNames.length > 0 &&
    authorNames.length === work.author.length
      ? { authorNames }
      : {}),
    year:
      publicationYear(work.published) ??
      publicationYear(work['published-print']) ??
      publicationYear(work['published-online']) ??
      publicationYear(work.issued),
    doi,
    canonicalUrl: `https://doi.org/${doiPath(doi)}`,
    fullTextUrl: fullTextLink(work.link),
    retrievalStatus: 'not-attempted',
    access: 'unknown',
    rights: 'unverified',
    licenseUrls: licenses(work.license),
    evidence: {
      provider: 'crossref',
      identifier: doi,
      profile: 'crossref-work-v1',
      metadataUrl,
      observedAt: new Date().toISOString(),
      responseSha256: sha256(body),
    },
  }
}

async function boundedBody(response: Response): Promise<Buffer | undefined> {
  const body = response.body
  if (!body) return undefined
  if (
    !/^application\/json(?:\s*;|$)/iu.test(
      response.headers.get('content-type') ?? '',
    ) ||
    Number(response.headers.get('content-length')) > bytesLimit
  ) {
    void body.cancel().catch(() => undefined)
    return undefined
  }
  const reader = body.getReader()
  const chunks: Uint8Array[] = []
  let size = 0
  try {
    while (true) {
      const { done, value } = await reader.read()
      if (done) return Buffer.concat(chunks, size)
      size += value.byteLength
      if (size > bytesLimit) {
        void reader.cancel().catch(() => undefined)
        return undefined
      }
      chunks.push(value)
    }
  } finally {
    reader.releaseLock()
  }
}

function advertisedInterval(headers: Headers): number {
  const count = Number(headers.get('x-rate-limit-limit'))
  const interval = /^(\d+(?:\.\d+)?)(ms|s)$/u.exec(
    headers.get('x-rate-limit-interval') ?? '',
  )
  if (!Number.isSafeInteger(count) || count < 1 || !interval)
    return defaultIntervalMs
  const duration = Number(interval[1]) * (interval[2] === 'ms' ? 1 : 1000)
  return Number.isFinite(duration)
    ? Math.max(defaultIntervalMs, Math.ceil(duration / count))
    : defaultIntervalMs
}

function retryDelay(value: string | null): number | undefined {
  if (!value) return undefined
  if (/^\d+$/u.test(value)) {
    const delay = Number(value) * 1000
    return Number.isSafeInteger(delay) ? delay : undefined
  }
  const date = Date.parse(value)
  return Number.isFinite(date) ? Math.max(0, date - Date.now()) : undefined
}

export function createCrossrefProvider({
  mailto,
  fetcher = fetch,
  now = () => performance.now(),
}: {
  mailto?: string
  fetcher?: typeof fetch
  now?: () => number
} = {}): DiscoveryProvider {
  let active = false
  let paused = false
  let intervalMs = defaultIntervalMs
  let nextStart = 0

  return {
    id: 'crossref',
    operations: ['doi-lookup'],
    async run(request, context) {
      if (request.operation !== 'doi-lookup') return { status: 'unavailable' }
      if (paused) return { status: 'limited' }
      const started = now()
      if (active || started < nextStart)
        return {
          status: 'limited',
          retryAfterMs: Math.max(
            active ? defaultIntervalMs : 0,
            Math.ceil(nextStart - started),
          ),
        }
      const metadataUrl = `${api}${doiPath(request.doi)}`
      const url = new URL(metadataUrl)
      if (mailto) url.searchParams.set('mailto', mailto)
      const signal = AbortSignal.any([
        context.signal,
        AbortSignal.timeout(timeoutMs),
      ])
      if (signal.aborted || !context.reserveRequest())
        return { status: 'unavailable' }

      active = true
      nextStart = started + intervalMs
      let httpStatus: number | undefined
      try {
        const response = await fetcher(url, {
          method: 'GET',
          redirect: 'error',
          signal,
          headers: {
            Accept: 'application/json',
            'User-Agent': 'Textora/0.0.0',
          },
        })
        httpStatus = response.status
        intervalMs = Math.max(intervalMs, advertisedInterval(response.headers))
        nextStart = Math.max(nextStart, started + intervalMs)
        if (httpStatus !== 200) {
          void response.body?.cancel().catch(() => undefined)
          const retry = retryDelay(response.headers.get('retry-after'))
          if (retry !== undefined)
            nextStart = Math.max(nextStart, now() + retry)
          if (httpStatus === 404) return { status: 'unresolved', httpStatus }
          if (httpStatus === 429 || httpStatus === 403) {
            if (httpStatus === 403 && retry === undefined) {
              paused = true
            } else if (retry === undefined) {
              nextStart = Math.max(nextStart, now() + defaultBackoffMs)
            }
            return {
              status: 'limited',
              httpStatus,
              retryAfterMs: paused
                ? undefined
                : Math.max(0, Math.ceil(nextStart - now())),
            }
          }
          return { status: 'unavailable', httpStatus, retryAfterMs: retry }
        }
        const body = await boundedBody(response)
        signal.throwIfAborted()
        const candidate =
          body && normalizeRecord(body, request.doi, metadataUrl)
        return candidate
          ? { status: 'complete', httpStatus, candidates: [candidate] }
          : { status: 'unavailable', httpStatus }
      } catch {
        return {
          status: signal.aborted ? 'timed-out' : 'unavailable',
          httpStatus,
        }
      } finally {
        active = false
      }
    },
  }
}
