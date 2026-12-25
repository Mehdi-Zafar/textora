import { z } from 'zod'
import type {
  DiscoveryProvider,
  MetadataCandidate,
  ProviderOutcome,
} from './discovery.js'
import type { Quota } from './discovery-quota.js'
import {
  metadataText,
  metadataUrl,
  readProviderJson,
  retryDelay,
} from './provider-http.js'

const provider = 'searxng'
const deadlineMs = 8000
const maxEngines = 32
const plainQuery = /^[\p{L}\p{N}][\p{L}\p{M}\p{N} ’'-]*$/u
const engineName = z.string().regex(/^[A-Za-z0-9][A-Za-z0-9 ._()-]{0,47}$/u)
const resultRow = z.object({
  url: z.string(),
  title: z.unknown().optional(),
  engine: z.unknown().optional(),
  engines: z.unknown().optional(),
})
const searchResponse = z.object({
  results: z.array(z.unknown()),
  unresponsive_engines: z.unknown().optional(),
})

function observedEngines(values: readonly unknown[]) {
  const names = new Set<string>()
  for (const value of values) {
    const name = engineName.safeParse(value).data
    if (name) names.add(name)
    if (names.size === maxEngines) break
  }
  return [...names].sort()
}

function searchCandidates(
  value: unknown,
  responseSha256: string,
  endpoint: string,
  limit: number,
): ProviderOutcome {
  const response = searchResponse.safeParse(value).data
  if (!response) return { status: 'unavailable' }
  const selected = response.results.slice(0, limit)
  const candidates: MetadataCandidate[] = []
  const resultEngines: unknown[] = []
  const observedAt = new Date().toISOString()
  for (const item of selected) {
    const row = resultRow.safeParse(item).data
    const url = metadataUrl(row?.url)
    if (!row || !url) continue
    resultEngines.push(
      row.engine,
      ...(Array.isArray(row.engines) ? row.engines.slice(0, maxEngines) : []),
    )
    candidates.push({
      title: metadataText(row.title),
      canonicalUrl: url,
      authors: [],
      access: 'unknown',
      licenseUrls: [],
      rights: 'unverified',
      retrievalStatus: 'not-attempted',
      evidence: {
        provider,
        identifier: url,
        profile: 'searxng-search-v1',
        metadataUrl: endpoint,
        observedAt,
        responseSha256,
      },
    })
  }
  const failures = response.unresponsive_engines
  const unresponsive = Array.isArray(failures)
    ? observedEngines(
        failures
          .slice(0, maxEngines)
          .map((entry) => (Array.isArray(entry) ? entry[0] : undefined)),
      )
    : undefined
  return {
    status:
      candidates.length < response.results.length ||
      (failures !== undefined &&
        (!Array.isArray(failures) || failures.length > 0))
        ? 'partial'
        : 'complete',
    candidates,
    upstream: {
      returnedResults: response.results.length,
      examinedResults: selected.length,
      resultEngines: observedEngines(resultEngines),
      ...(Array.isArray(failures) &&
      (failures.length === 0 || unresponsive?.length)
        ? { unresponsiveEngines: unresponsive }
        : {}),
    },
  }
}

export function searxngSearch(options: {
  origin: string
  quota: Quota
  fetcher: typeof fetch
}): DiscoveryProvider {
  const endpoint = new URL('/search', options.origin).href
  return {
    id: provider,
    operations: ['search'],
    async run(request, context) {
      if (request.operation !== 'search' || !plainQuery.test(request.query))
        return { status: 'invalid-input' }
      const settle = await options.quota(provider, 0, 0)
      if (!settle) return { status: 'limited' }
      let delay = 0
      let httpStatus: number | undefined
      const signal = AbortSignal.any([
        context.signal,
        AbortSignal.timeout(deadlineMs),
      ])
      try {
        signal.throwIfAborted()
        const body = new URLSearchParams({
          q: request.query,
          format: 'json',
          categories: 'general',
          pageno: '1',
          safesearch: '2',
        })
        if (!context.reserveRequest()) return { status: 'unavailable' }
        const response = await options.fetcher(endpoint, {
          method: 'POST',
          body,
          signal,
          credentials: 'omit',
          redirect: 'error',
          headers: {
            Accept: 'application/json',
            'User-Agent': 'Textora/0.0.0',
          },
        })
        httpStatus = response.status
        if (!response.ok) {
          void response.body?.cancel().catch(() => undefined)
          delay =
            retryDelay(response.headers) || (httpStatus === 429 ? 60_000 : 0)
          return {
            status: httpStatus === 429 ? 'limited' : 'unavailable',
            httpStatus,
            ...(delay ? { retryAfterMs: delay } : {}),
          }
        }
        const { value, responseSha256 } = await readProviderJson(response)
        signal.throwIfAborted()
        return {
          ...searchCandidates(
            value,
            responseSha256,
            endpoint,
            context.candidateLimit,
          ),
          httpStatus,
        }
      } catch {
        return {
          status: signal.aborted ? 'timed-out' : 'unavailable',
          httpStatus,
        }
      } finally {
        await settle(0, delay)
      }
    },
  }
}
