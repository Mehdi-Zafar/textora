import { Buffer } from 'node:buffer'
import { performance } from 'node:perf_hooks'
import { normalizeDoi } from './doi.js'

export type DiscoveryRequest =
  | { operation: 'doi-lookup'; doi: string }
  | { operation: 'search'; query: string }

export type DiscoveryOperation = DiscoveryRequest['operation']

export interface MetadataCandidate {
  readonly title?: string
  readonly authors: readonly string[]
  readonly authorNames?: readonly string[]
  readonly year?: number
  readonly doi?: string
  readonly canonicalUrl: string
  readonly abstract?: string
  readonly fullTextUrl?: string
  readonly retrievalStatus: 'not-attempted'
  readonly access: 'unknown' | 'open' | 'restricted'
  readonly rights: 'unverified'
  readonly reportedLicenseFamily?: 'CC-BY' | 'CC0'
  readonly licenseUrls: readonly string[]
  readonly evidence: {
    readonly provider: string
    readonly identifier: string
    readonly profile: string
    readonly metadataUrl: string
    readonly observedAt: string
    readonly responseSha256: string
  }
}

export interface ProviderOutcome {
  readonly status:
    | 'complete'
    | 'partial'
    | 'unresolved'
    | 'limited'
    | 'unavailable'
    | 'timed-out'
    | 'invalid-input'
  readonly candidates?: readonly MetadataCandidate[]
  readonly httpStatus?: number
  readonly retryAfterMs?: number
  readonly upstream?: {
    readonly returnedResults: number
    readonly examinedResults: number
    readonly resultEngines: readonly string[]
    readonly unresponsiveEngines?: readonly string[]
  }
}

export interface ProviderContext {
  readonly signal: AbortSignal
  readonly candidateLimit: number
  /** Reserve immediately before the single outbound request. */
  reserveRequest(): boolean
}

export interface DiscoveryProvider {
  readonly id: string
  readonly operations: readonly DiscoveryOperation[]
  run(
    request: DiscoveryRequest,
    context: ProviderContext,
  ): Promise<ProviderOutcome>
}

type Skipped =
  | 'disabled'
  | 'unsupported'
  | 'consent-required'
  | 'budget-exhausted'
  | 'cancelled'

export interface DiscoveryResult extends Omit<
  ProviderOutcome,
  'status' | 'candidates'
> {
  readonly status: ProviderOutcome['status'] | Skipped
  readonly provider: string
  readonly operation: DiscoveryOperation
  readonly requestsSent: number
  readonly candidates: readonly MetadataCandidate[]
}

export interface DiscoveryLimits {
  readonly requestsPerProvider: number
  readonly candidatesPerRequest: number
  readonly timeoutMs: number
}

export interface DiscoveryJobOptions {
  readonly hasConsent?: (
    provider: string,
    operation: DiscoveryOperation,
  ) => boolean
  readonly signal?: AbortSignal
}

function normalizeRequest(
  request: DiscoveryRequest,
): DiscoveryRequest | undefined {
  if (request.operation === 'doi-lookup') {
    const doi = normalizeDoi(request.doi)
    return doi ? { operation: 'doi-lookup', doi } : undefined
  }
  const query = request.query.trim()
  if (query && Buffer.byteLength(query) <= 256 && !/\p{C}/u.test(query))
    return { operation: 'search', query }
}

export function createDiscoveryService(
  config: { readonly enabled: boolean; readonly limits: DiscoveryLimits },
  enabledProviders: readonly DiscoveryProvider[],
  observe?: (provider: string, status: DiscoveryResult['status']) => void,
) {
  const providers = new Map(
    enabledProviders.map((provider) => [provider.id, provider]),
  )
  const { requestsPerProvider, candidatesPerRequest, timeoutMs } = config.limits

  return {
    startJob({ hasConsent, signal }: DiscoveryJobOptions = {}) {
      const deadline = performance.now() + timeoutMs
      const spent = new Map<string, number>()

      return {
        async run(
          providerId: string,
          input: DiscoveryRequest,
        ): Promise<DiscoveryResult> {
          const { operation } = input
          let requestsSent = 0
          function outcome(status: DiscoveryResult['status']): DiscoveryResult {
            if (requestsSent) observe?.(providerId, status)
            return {
              provider: providerId,
              operation,
              status,
              requestsSent,
              candidates: [],
            }
          }
          function blocked(): Skipped | undefined {
            if (signal?.aborted) return 'cancelled'
            if (hasConsent?.(providerId, operation) !== true)
              return 'consent-required'
            if (
              performance.now() >= deadline ||
              (spent.get(providerId) ?? 0) >= requestsPerProvider
            )
              return 'budget-exhausted'
          }

          const provider = providers.get(providerId)
          if (!config.enabled || !provider) return outcome('disabled')
          if (!provider.operations.includes(operation))
            return outcome('unsupported')
          const reason = blocked()
          if (reason) return outcome(reason)
          const request = normalizeRequest(input)
          if (!request) return outcome('invalid-input')

          const remaining = Math.ceil(deadline - performance.now())
          if (remaining <= 0) return outcome('budget-exhausted')
          const timeout = AbortSignal.timeout(remaining)
          const requestSignal = signal
            ? AbortSignal.any([signal, timeout])
            : timeout
          let refused: Skipped | undefined
          let result: ProviderOutcome
          try {
            result = await provider.run(request, {
              signal: requestSignal,
              candidateLimit: candidatesPerRequest,
              reserveRequest() {
                if (requestsSent) return false
                refused = blocked()
                if (refused || requestSignal.aborted) return false
                spent.set(providerId, (spent.get(providerId) ?? 0) + 1)
                requestsSent = 1
                return true
              },
            })
          } catch {
            result = { status: 'unavailable' }
          }
          if (signal?.aborted) return outcome('cancelled')
          if (hasConsent?.(providerId, operation) !== true)
            return outcome('consent-required')
          if (refused) return outcome(refused)
          if (timeout.aborted || performance.now() >= deadline)
            return outcome(requestsSent ? 'timed-out' : 'budget-exhausted')

          const candidates =
            result.status === 'complete' || result.status === 'partial'
              ? (result.candidates ?? [])
              : []
          const capped = candidates.length > candidatesPerRequest
          return {
            ...outcome(capped ? 'partial' : result.status),
            candidates: candidates.slice(0, candidatesPerRequest),
            ...(result.httpStatus === undefined
              ? {}
              : { httpStatus: result.httpStatus }),
            ...(result.retryAfterMs === undefined
              ? {}
              : { retryAfterMs: result.retryAfterMs }),
            ...(result.upstream ? { upstream: result.upstream } : {}),
          }
        },
      }
    },
  }
}
