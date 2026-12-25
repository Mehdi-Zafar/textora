import type { loadConfig } from './config.js'
import { createCrossrefProvider } from './crossref.js'
import { createDiscoveryService } from './discovery.js'
import type { Quota } from './discovery-quota.js'
import type { PrismaClient } from './generated/prisma/client.js'
import { metadataSearch, searchProviders } from './metadata-search.js'
import { providerObserver } from './operational-health.js'
import { searxngSearch } from './searxng.js'

export type {
  DiscoveryOperation,
  DiscoveryRequest,
  DiscoveryResult,
  MetadataCandidate,
} from './discovery.js'
export { discoveryQuota } from './discovery-quota.js'

type DiscoveryConfig = ReturnType<typeof loadConfig>['discovery']
export type DiscoveryRuntime = ReturnType<typeof createDiscoveryRuntime>

export function enabledSearchProviders(config: DiscoveryConfig) {
  return !config.enabled
    ? []
    : searchProviders.filter((provider) =>
        provider === 'openalex'
          ? config.openAlex.enabled
          : provider === 'europe-pmc'
            ? config.europePmc
            : Boolean(config.searxngUrl),
      )
}

/** Create one runtime per process and start a separate budget for each job. */
export function createDiscoveryRuntime(
  config: DiscoveryConfig,
  fetcher = fetch,
  quota?: Quota,
  database?: PrismaClient,
) {
  return createDiscoveryService(
    config,
    [
      ...(config.crossref.enabled
        ? [createCrossrefProvider({ mailto: config.crossref.mailto, fetcher })]
        : []),
      ...(quota
        ? enabledSearchProviders(config).map((provider) =>
            provider === 'searxng'
              ? searxngSearch({ origin: config.searxngUrl!, quota, fetcher })
              : metadataSearch(provider, {
                  quota,
                  fetcher,
                  key:
                    provider === 'openalex' ? config.openAlex.key : undefined,
                }),
          )
        : []),
    ],
    database && providerObserver(database),
  )
}
