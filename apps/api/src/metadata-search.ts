import { setTimeout } from 'node:timers/promises'
import { z } from 'zod'
import type {
  DiscoveryProvider,
  MetadataCandidate,
  ProviderOutcome,
} from './discovery.js'
import type { Quota } from './discovery-quota.js'
import { doiPath, normalizeDoi } from './doi.js'
import { europePmcSearch, normalizeEuropePmc } from './europe-pmc.js'
import {
  metadataText,
  publicationYear,
  readProviderJson,
  retryDelay,
} from './provider-http.js'

export const searchProviders = ['openalex', 'europe-pmc', 'searxng'] as const
export type SearchProvider = (typeof searchProviders)[number]
type AcademicProvider = Exclude<SearchProvider, 'searxng'>
const openAlex = 'https://api.openalex.org'
const openAlexCreditsPerDollar = 10_000
const openAlexSearchCredits = 10
const authorNames = z.array(
  z.object({ author: z.object({ display_name: z.string() }) }),
)
const records = z.array(z.unknown())
const object = z.record(z.string(), z.unknown())

type Fields = Pick<
  MetadataCandidate,
  | 'canonicalUrl'
  | 'title'
  | 'authors'
  | 'year'
  | 'doi'
  | 'fullTextUrl'
  | 'access'
  | 'licenseUrls'
  | 'reportedLicenseFamily'
> & { identifier: string }

function normalize(id: AcademicProvider, value: unknown): Fields | undefined {
  if (id === 'europe-pmc') return normalizeEuropePmc(value)
  const item = object.safeParse(value).data
  if (!item) return
  const doi = typeof item.doi === 'string' ? normalizeDoi(item.doi) : undefined
  if (id === 'openalex') {
    const identifier =
      typeof item.id === 'string' &&
      /^https:\/\/openalex\.org\/W\d{1,20}$/u.test(item.id)
        ? item.id
        : undefined
    if (!identifier) return
    return {
      identifier,
      title: metadataText(item.title),
      year: publicationYear(item.publication_year),
      authors: (authorNames.safeParse(item.authorships).data ?? [])
        .slice(0, 50)
        .flatMap(({ author }) => metadataText(author.display_name, 160) ?? []),
      doi,
      canonicalUrl: doi ? `https://doi.org/${doiPath(doi)}` : identifier,
      licenseUrls: [],
      access: 'unknown',
    }
  }
}

const usage = z.object({
  rate_limit: z.object({
    daily_budget_usd: z.number(),
    daily_remaining_usd: z.number(),
    prepaid_balance_usd: z.literal(0),
    resets_in_seconds: z.number().int().min(1).max(86400),
    endpoint_costs_usd: z.object({ search: z.literal(0.001) }),
  }),
})

function creditsHeader(headers: Headers, name: string) {
  const value = headers.get(name)
  return value && /^\d{1,6}$/u.test(value) ? Number(value) : undefined
}

export function metadataSearch(
  id: AcademicProvider,
  options: {
    quota: Quota
    fetcher: typeof fetch
    key?: string
  },
): DiscoveryProvider {
  const endpoint = id === 'openalex' ? `${openAlex}/works` : europePmcSearch
  const allowance = options.key ? 1 : 0.1
  const freeCredits = allowance * openAlexCreditsPerDollar
  const spendingCap = freeCredits / 2
  return {
    id,
    operations: ['search'],
    async run(request, context): Promise<ProviderOutcome> {
      if (request.operation !== 'search') return { status: 'unavailable' }
      const academic = id === 'openalex'
      const charge = academic ? openAlexSearchCredits : 0
      const settle = await options.quota(id, academic ? spendingCap : 0, charge)
      if (!settle) return { status: 'limited' }
      let actual = 0
      let delay = 0
      const signal = AbortSignal.any([
        context.signal,
        AbortSignal.timeout(15_000),
      ])
      const headers = {
        Accept: 'application/json',
        'User-Agent': 'Textora/0.0.0',
        ...(academic && options.key
          ? { Authorization: `Bearer ${options.key}` }
          : {}),
      }
      const get = (url: URL | string) =>
        options.fetcher(url, { signal, headers, redirect: 'error' })
      try {
        signal.throwIfAborted()
        let resetDelay = 0
        if (academic) {
          const preflight = await get(`${openAlex}/rate-limit`)
          if (!preflight.ok) {
            void preflight.body?.cancel().catch(() => undefined)
            delay = retryDelay(preflight.headers) || 60_000
            return {
              status: preflight.status === 429 ? 'limited' : 'unavailable',
              httpStatus: preflight.status,
              retryAfterMs: delay,
            }
          }
          const status = usage.safeParse(
            (await readProviderJson(preflight)).value,
          ).data?.rate_limit
          if (
            !status ||
            status.daily_budget_usd !== allowance ||
            status.daily_remaining_usd < 0 ||
            status.daily_remaining_usd > allowance
          ) {
            delay = 60_000
            return { status: 'unavailable' }
          }
          resetDelay = status.resets_in_seconds * 1000
          const remainingCredits = Math.round(
            status.daily_remaining_usd * openAlexCreditsPerDollar,
          )
          if (remainingCredits < freeCredits - spendingCap + charge) {
            delay = resetDelay
            return { status: 'limited', retryAfterMs: delay }
          }
          await setTimeout(1000, undefined, { signal })
        }
        const url = new URL(endpoint)
        if (academic) {
          url.searchParams.set('search', request.query)
          url.searchParams.set('per_page', String(context.candidateLimit))
          url.searchParams.set(
            'select',
            'id,doi,title,publication_year,authorships',
          )
        } else {
          url.searchParams.set(
            'query',
            `"${request.query.replace(/"/gu, '')}" OPEN_ACCESS:Y`,
          )
          url.searchParams.set('format', 'json')
          url.searchParams.set('resultType', 'core')
          url.searchParams.set('pageSize', String(context.candidateLimit))
        }
        signal.throwIfAborted()
        if (!context.reserveRequest()) return { status: 'unavailable' }
        actual = charge
        const response = await get(url)
        const httpStatus = response.status
        if (!response.ok) {
          void response.body?.cancel().catch(() => undefined)
          delay =
            retryDelay(response.headers) || (httpStatus === 429 ? 60_000 : 1000)
          return {
            status: httpStatus === 429 ? 'limited' : 'unavailable',
            httpStatus,
            retryAfterMs: delay,
          }
        }
        if (academic) {
          const billed = creditsHeader(
            response.headers,
            'x-ratelimit-credits-used',
          )
          const remaining = creditsHeader(
            response.headers,
            'x-ratelimit-remaining',
          )
          const prepaid = response.headers.get(
            'x-ratelimit-prepaid-remaining-usd',
          )
          actual = Math.max(charge, billed ?? charge)
          if (
            billed === undefined ||
            billed > charge ||
            remaining === undefined ||
            remaining > freeCredits ||
            (prepaid !== null && !/^0(?:\.0+)?$/u.test(prepaid))
          ) {
            delay = resetDelay
            void response.body?.cancel().catch(() => undefined)
            return { status: 'unavailable', httpStatus, retryAfterMs: delay }
          }
          actual = billed
          if (remaining < freeCredits - spendingCap + charge) delay = resetDelay
        }
        const { value, responseSha256 } = await readProviderJson(response)
        const payload = object.safeParse(value).data
        const entries =
          id === 'europe-pmc'
            ? object.safeParse(payload?.resultList).data?.result
            : payload?.results
        const rows = records.safeParse(entries).data
        if (!rows) return { status: 'unavailable', httpStatus }
        const observedAt = new Date().toISOString()
        const selected = rows.slice(0, context.candidateLimit)
        const candidates = selected.flatMap((row) => {
          const fields = normalize(id, row)
          if (!fields) return []
          const { identifier, ...metadata } = fields
          return [
            {
              ...metadata,
              retrievalStatus: 'not-attempted' as const,
              rights: 'unverified' as const,
              evidence: {
                provider: id,
                identifier,
                profile: `${id}-search-v1`,
                metadataUrl: endpoint,
                observedAt,
                responseSha256,
              },
            },
          ]
        })
        return {
          status:
            candidates.length !== selected.length ? 'partial' : 'complete',
          candidates,
          httpStatus,
        }
      } catch {
        if (academic) delay = Math.max(delay, 60_000)
        return { status: signal.aborted ? 'timed-out' : 'unavailable' }
      } finally {
        await settle(actual, delay)
      }
    },
  }
}
