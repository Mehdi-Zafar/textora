import { randomUUID } from 'node:crypto'
import { performance } from 'node:perf_hooks'
import { setTimeout } from 'node:timers/promises'
import type { loadConfig } from './config.js'
import type { ConnectedSettings } from './connected-settings.js'
import type { DiscoveryResult, MetadataCandidate } from './discovery.js'
import { discoveryQuota } from './discovery-quota.js'
import { createDiscoveryRuntime } from './discovery-runtime.js'
import {
  matchingArticleLicense,
  permittedArticle,
  retrieveEuropePmcArticle,
} from './europe-pmc.js'
import type { ExtractDocument } from './extraction.js'
import type { PrismaClient } from './generated/prisma/client.js'
import { sha256 } from './hash.js'
import { publicRetrieval, type RetrievePublic } from './public-retrieval.js'

const expiry = 24 * 60 * 60 * 1000
const attemptsLimit = 5
type Config = ReturnType<typeof loadConfig>['discovery']
type Retrieval =
  | 'metadata-only'
  | 'deduplicated'
  | 'budget-exhausted'
  | 'limited'
  | 'invalid'
  | 'unavailable'
  | 'timed-out'
  | 'retrieved'
  | 'reused'
export type ConnectedCoverage = {
  providers: {
    provider: string
    status: DiscoveryResult['status']
    requests: number
    candidates: number
    httpStatus?: number
    retryAfterMs?: number
    upstream?: DiscoveryResult['upstream']
  }[]
  sources: {
    url: string
    provider: string
    status: Retrieval
    httpStatus?: number
    retryAfterMs?: number
  }[]
  comparedSources: number
}

export function connectedAnalysis(
  database: PrismaClient,
  config: Config,
  extract: ExtractDocument,
  {
    fetcher = fetch,
    retrieve = publicRetrieval(),
    now = Date.now,
  }: {
    fetcher?: typeof fetch
    retrieve?: RetrievePublic
    now?: () => number
  } = {},
) {
  const runtime = createDiscoveryRuntime(
    config,
    fetcher,
    discoveryQuota(database, now),
    database,
  )
  const retrievalQuota = discoveryQuota(database)
  let nextRetrieval = 0
  return async (
    settings: ConnectedSettings,
    signal: AbortSignal,
    allowed: () => Promise<boolean>,
    limit: number,
  ) => {
    const timeout = AbortSignal.any([
      signal,
      AbortSignal.timeout(config.limits.timeoutMs),
    ])
    const coverage: ConnectedCoverage = {
      providers: [],
      sources: [],
      comparedSources: 0,
    }
    const job = runtime.startJob({
      hasConsent: (id, operation) =>
        operation === 'search' &&
        !timeout.aborted &&
        settings.providers.some((provider) => provider === id),
      signal: timeout,
    })
    const candidates: MetadataCandidate[] = []
    for (const provider of settings.providers) {
      const result =
        !timeout.aborted && (await allowed())
          ? await job.run(provider, {
              operation: 'search',
              query: settings.phrase,
            })
          : undefined
      coverage.providers.push({
        provider,
        status: result?.status ?? 'cancelled',
        requests: result?.requestsSent ?? 0,
        candidates: result?.candidates.length ?? 0,
        ...(result?.httpStatus === undefined
          ? {}
          : { httpStatus: result.httpStatus }),
        ...(result?.retryAfterMs === undefined
          ? {}
          : { retryAfterMs: result.retryAfterMs }),
        ...(result?.upstream ? { upstream: result.upstream } : {}),
      })
      if (result) candidates.push(...result.candidates)
    }
    const sources = []
    const seen = new Set<string>()
    const attemptedUrls = new Set<string>()
    const hashes = new Set<string>()
    let attempts = 0
    let retrievalLimited = false
    if (candidates.length)
      await database.externalSourceCache.deleteMany({
        where: { expiresAt: { lte: new Date(now()) } },
      })
    for (const candidate of candidates) {
      const row: ConnectedCoverage['sources'][number] = {
        url: candidate.canonicalUrl,
        provider: candidate.evidence.provider,
        status: 'metadata-only',
      }
      coverage.sources.push(row)
      const article = permittedArticle(candidate)
      if (!article) continue
      const keys = [
        article.url,
        candidate.canonicalUrl,
        ...(candidate.doi ? [candidate.doi] : []),
      ]
      if (attemptedUrls.has(article.url) || keys.some((key) => seen.has(key))) {
        row.status = 'deduplicated'
        continue
      }
      if (timeout.aborted || !(await allowed())) {
        row.status = 'timed-out'
        continue
      }
      if (sources.length >= limit) {
        row.status = 'budget-exhausted'
        continue
      }
      attemptedUrls.add(article.url)
      const cached = await database.externalSourceCache.findUnique({
        where: { url: article.url, expiresAt: { gt: new Date(now()) } },
      })
      let source =
        cached &&
        cached.extractionProfile === 'textora-extraction-v1/jats-body-v1' &&
        matchingArticleLicense(article.license, cached.license) &&
        sha256(cached.text) === cached.textSha256
          ? cached
          : null
      if (source) row.status = 'reused'
      else {
        if (attempts >= attemptsLimit) {
          row.status = 'budget-exhausted'
          continue
        }
        if (retrievalLimited) {
          row.status = 'limited'
          continue
        }
        try {
          const wait = nextRetrieval - performance.now()
          if (wait > 0) await setTimeout(wait, undefined, { signal: timeout })
          if (timeout.aborted || !(await allowed())) {
            row.status = 'timed-out'
            continue
          }
          const settle = await retrievalQuota('pmc-efetch', 0, 0)
          if (!settle) {
            retrievalLimited = true
            row.status = 'limited'
            continue
          }
          let cooldown = 0
          type ArticleResult = Awaited<
            ReturnType<typeof retrieveEuropePmcArticle>
          >
          let result: ArticleResult
          try {
            if (timeout.aborted || !(await allowed())) {
              row.status = 'timed-out'
              continue
            }
            attempts++
            result = await retrieveEuropePmcArticle(
              candidate,
              retrieve,
              extract,
              timeout,
            )
            cooldown = 'retryAfterMs' in result ? (result.retryAfterMs ?? 0) : 0
          } finally {
            await settle(0, cooldown)
            nextRetrieval = performance.now() + 1050
          }
          if (result.status !== 'retrieved') {
            row.status = result.status
            if ('httpStatus' in result) row.httpStatus = result.httpStatus
            if ('retryAfterMs' in result) row.retryAfterMs = result.retryAfterMs
            retrievalLimited = result.status === 'limited' || cooldown > 0
            continue
          }
          if (timeout.aborted || !(await allowed())) {
            row.status = 'timed-out'
            continue
          }
          source = {
            ...result.source,
            retrievedAt: new Date(now()),
            expiresAt: new Date(now() + expiry),
          }
          row.status = 'retrieved'
        } catch {
          row.status = timeout.aborted ? 'timed-out' : 'unavailable'
          continue
        }
      }
      if (timeout.aborted || !(await allowed())) {
        row.status = 'timed-out'
        continue
      }
      if (row.status === 'retrieved') {
        await database.externalSourceCache.upsert({
          where: { url: article.url },
          create: source,
          update: source,
        })
      }
      keys.forEach((key) => seen.add(key))
      if (hashes.has(source.textSha256)) {
        row.status = 'deduplicated'
        continue
      }
      hashes.add(source.textSha256)
      sources.push({
        id: randomUUID(),
        text: source.text,
        textSha256: source.textSha256,
        extractionProfile: source.extractionProfile,
        indexProfile: null,
        provenance: [
          {
            title: candidate.title ?? article.identifier,
            origin: 'EXTERNAL' as const,
            license: source.license,
            fileSha256: source.contentSha256,
          },
        ],
        external: {
          url: candidate.canonicalUrl,
          authors: [...candidate.authors],
          retrievalUrl: source.url,
          retrievedAt: source.retrievedAt.toISOString(),
          provider: candidate.evidence,
        },
      })
    }
    return { sources, coverage }
  }
}

export type ConnectedAnalysis = ReturnType<typeof connectedAnalysis>
