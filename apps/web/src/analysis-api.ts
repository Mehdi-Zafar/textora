import { z } from 'zod'

const count = z.number().int().nonnegative()
const timestamp = z.iso.datetime()
const ids = z.array(z.uuid()).max(20)
const matchType = z.enum(['exact', 'near-exact'])
const filters = z.object({
  excludedSourceIds: ids,
  matchTypes: z.array(matchType).max(2),
  minimumMatchWords: z.number().int().min(5).max(50_000),
  excludeQuotations: z.boolean(),
  excludeBibliography: z.boolean(),
})
export type AnalysisFilters = z.infer<typeof filters>
export const providerId = z.enum(['openalex', 'europe-pmc', 'searxng'])
export type ProviderId = z.infer<typeof providerId>
export const providerNames = {
  openalex: 'OpenAlex',
  'europe-pmc': 'Europe PMC',
  searxng: 'SearXNG',
}
export const providerOptions = z.object({
  providers: z.array(providerId).max(3),
})
export type AnalysisSelection = {
  documentId: string
  versionId: string
  sourceIds: string[]
  referenceVersionIds: string[]
  filters: AnalysisFilters
  connected?: { consent: true; phrase: string; providers: ProviderId[] }
}

const target = z.object({
  jobId: z.uuid(),
  documentId: z.uuid(),
  documentTitle: z.string(),
  versionId: z.uuid(),
  versionNumber: count,
  createdAt: timestamp,
})
export const jobState = z.enum([
  'queued',
  'preparing',
  'comparing',
  'scoring',
  'complete',
  'partial',
  'failed',
  'canceled',
])
export const analysisJob = target.extend({
  connected: z.literal(true).optional(),
  sourceIds: ids,
  referenceVersionIds: ids,
  state: jobState,
  processedSources: count,
  attempt: count,
  reason: z.string().nullable(),
  updatedAt: timestamp,
})
export type AnalysisJob = z.infer<typeof analysisJob>
export const analysisHistory = z.object({
  jobs: z.array(analysisJob).max(25),
  nextCursor: z.uuid().nullable(),
})

export const analysisConfiguration = z.object({
  document: z.object({
    id: z.uuid(),
    title: z.string(),
    version: z.object({
      id: z.uuid(),
      number: count,
      analysisReady: z.boolean(),
    }),
  }),
  references: z
    .array(
      z.object({
        id: z.uuid(),
        title: z.string(),
        kind: z.enum(['document', 'source']),
      }),
    )
    .max(20),
  unavailableSources: count,
  settings: filters,
  connected: z
    .object({ phrase: z.string(), providers: z.array(providerId).max(3) })
    .nullable(),
})
export type AnalysisConfiguration = z.infer<typeof analysisConfiguration>

const outcomes = z.object({
  complete: count,
  truncated: count,
  limited: count,
  unavailable: count,
})
export const reportOverview = target.extend({
  status: z.enum(['complete', 'partial']),
  semanticAvailable: z.literal(true).optional(),
  settings: filters,
  connected: z
    .object({
      providers: z
        .array(
          z.object({
            provider: providerId,
            status: z.string(),
            requests: count,
            candidates: count,
            httpStatus: count.optional(),
            retryAfterMs: count.optional(),
            upstream: z
              .object({
                returnedResults: count,
                examinedResults: count,
                resultEngines: z.array(z.string()),
                unresponsiveEngines: z.array(z.string()).optional(),
              })
              .optional(),
          }),
        )
        .max(3),
      sources: z
        .array(
          z.object({
            url: z.string(),
            provider: providerId,
            status: z.string(),
            httpStatus: count.optional(),
            retryAfterMs: count.optional(),
          }),
        )
        .max(30),
      comparedSources: count,
    })
    .optional(),
  score: z.object({
    profile: z.literal('lexical-score-v1'),
    status: z.enum(['available', 'no-coverage', 'no-eligible-words']),
    totalWords: count,
    eligibleWords: count,
    comparableSources: count,
    exactWords: count,
    nearExactWords: count,
    matchedWords: count,
    percentage: z.number().min(0).max(100).nullable(),
  }),
  coverage: z.object({
    requestedSources: count,
    comparedSources: count,
    completeSources: count,
    matchedSources: count,
    exact: outcomes,
    nearExact: outcomes,
  }),
})
export type ReportOverview = z.infer<typeof reportOverview>

const comparisonRange = z.tuple([count, count])
const excerpt = z.object({
  text: z.string().max(4_000),
  truncated: z.boolean(),
  range: comparisonRange,
})
export const semanticCandidates = z.object({
  jobId: z.uuid(),
  profile: z.string(),
  minimumCosine: z.number().min(0).max(1),
  topK: count.min(1).max(20),
  coverage: z.object({
    requestedSources: count,
    indexedSources: count,
    comparedSources: count,
    indexedWindows: count,
    truncatedSources: count,
    queryWindows: count,
    queryTruncated: z.boolean(),
  }),
  candidates: z
    .array(
      z.object({
        sourceId: z.uuid(),
        sourceTextSha256: z.string().regex(/^[a-f0-9]{64}$/u),
        cosine: z.number().min(0).max(1),
        provenance: z
          .object({
            title: z.string(),
            license: z.string().nullable(),
            origin: z.enum(['LOCAL_FILE', 'PASTED_TEXT']),
          })
          .nullable(),
        submitted: excerpt,
        source: excerpt,
      }),
    )
    .max(20),
})
const comparisonPassage = excerpt.extend({
  citations: z.array(excerpt).max(6).nullable(),
})
export const reportComparison = z.object({
  jobId: z.uuid(),
  sourceId: z.uuid(),
  matchIndex: count.max(1127),
  type: matchType,
  reference: z.object({ documentId: z.uuid(), versionId: z.uuid() }).optional(),
  submitted: comparisonPassage,
  source: comparisonPassage,
  alignment: z
    .array(
      z.object({
        operation: z.enum(['equal', 'substitution', 'insertion', 'deletion']),
        wordCount: z.number().int().positive().max(50_000),
        submitted: comparisonRange.nullable(),
        source: comparisonRange.nullable(),
      }),
    )
    .min(1)
    .max(13),
})
export type ReportComparison = z.infer<typeof reportComparison>

export const selectableSources = z.object({
  sources: z
    .array(
      z.object({
        id: z.uuid(),
        provenance: z.array(z.object({ title: z.string() })).max(1),
      }),
    )
    .max(25),
  nextCursor: z.uuid().nullable(),
})
