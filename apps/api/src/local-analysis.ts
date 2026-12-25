import { z } from 'zod'
import type {
  ConnectedAnalysis,
  ConnectedCoverage,
} from './connected-analysis.js'
import { connectedSettings, eligiblePhrase } from './connected-settings.js'
import {
  ComparisonUnavailable,
  type ComparisonClient,
  type ExactComparison,
  type NearExactComparison,
} from './comparison-client.js'
import { excerpt, validateRange } from './comparison-evidence.js'
import {
  type AnalysisJob,
  Prisma,
  type PrismaClient,
} from './generated/prisma/client.js'
import { sha256 } from './hash.js'
import {
  calculateSimilarity,
  scoreFilters,
  type ScoreText,
} from './similarity-score.js'
import { lexicalProfile } from './source-index.js'

const running = ['PREPARING', 'COMPARING', 'SCORING'] as const
export const activeJobStates = ['QUEUED', ...running] as const
export const retryableJobStates = ['FAILED', 'CANCELED'] as const
const maxAttempts = 3
const leaseDuration = 90_000

export type Delivery = { id: string; generation: number }
type Scope = { ownerId: string; versionId: string }
type Result = ExactComparison | NearExactComparison
type Evidence<T extends Result> = Omit<T, 'matches'> & {
  matches: (T['matches'][number] & {
    sourceEvidence: ReturnType<typeof excerpt>
    submittedEvidence: ReturnType<typeof excerpt>
  })[]
}
type Outcome = 'complete' | 'truncated' | 'input-limit' | 'unavailable'
type SourceEvidence = {
  sourceId: string
  textSha256: string | null
  extractionProfile: string | null
  indexProfile: string | null
  provenance: {
    title: string
    origin: 'LOCAL_FILE' | 'PASTED_TEXT' | 'DOCUMENT_VERSION' | 'EXTERNAL'
    license: string | null
    fileSha256: string | null
  } | null
  reference?: { documentId: string; versionId: string; versionNumber: number }
  external?: Awaited<
    ReturnType<ConnectedAnalysis>
  >['sources'][number]['external']
  coverage: { exact: Outcome; nearExact: Outcome }
  exact: Evidence<ExactComparison> | null
  nearExact: Evidence<NearExactComparison> | null
}

export type SavedReport = {
  profile: 'local-similarity-report-v1'
  documentId: string
  versionId: string
  submittedTitle?: string
  submittedFileSha256: string
  extractionProfile: string
  algorithms: {
    exact: 'exact-alignment-v2'
    nearExact: 'near-exact-alignment-v1'
  }
  settings: ReturnType<typeof scoreFilters.parse>
  scoreText: ScoreText
  initialScore: ReturnType<typeof calculateSimilarity>
  coverage: {
    requestedSources: number
    comparedSources: number
    completeSources: number
  }
  sources: SourceEvidence[]
  connected?: ConnectedCoverage
}

function ownedDocument(ownerId: string) {
  return {
    ownerId,
    state: 'READY' as const,
    owner: { deletionStartedAt: null },
  }
}

export function ownedAnalysis(ownerId: string) {
  const version = { document: ownedDocument(ownerId) }
  return { ownerId, version, references: { every: { version } } }
}

export function versionScope({ ownerId, versionId }: Scope) {
  return { id: versionId, document: ownedDocument(ownerId) }
}

export function sourceScope(ownerId: string) {
  return { ownerId, indexProfile: lexicalProfile }
}

function leased(delivery: Delivery): Prisma.AnalysisJobWhereInput {
  return {
    ...delivery,
    state: { in: [...running] },
    leaseUntil: { gt: new Date() },
  }
}

export async function pendingDeliveries(database: PrismaClient) {
  const now = new Date()
  const interrupted = { state: { in: [...running] }, leaseUntil: { lte: now } }
  await database.$transaction([
    database.analysisJob.updateMany({
      where: {
        ...interrupted,
        attempt: { lt: maxAttempts },
        connected: { equals: Prisma.DbNull },
      },
      data: {
        state: 'QUEUED',
        generation: { increment: 1 },
        availableAt: now,
        leaseUntil: null,
        reason: 'WORKER_INTERRUPTED',
        processedSources: 0,
      },
    }),
    database.analysisJob.updateMany({
      where: {
        ...interrupted,
        OR: [
          { attempt: { gte: maxAttempts } },
          { connected: { not: Prisma.DbNull } },
        ],
      },
      data: { state: 'FAILED', reason: 'WORKER_INTERRUPTED', leaseUntil: null },
    }),
  ])
  return database.analysisJob.findMany({
    where: { state: 'QUEUED', availableAt: { lte: now } },
    orderBy: [{ availableAt: 'asc' }, { createdAt: 'asc' }, { id: 'asc' }],
    take: 25,
    select: { id: true, generation: true },
  })
}

class LeaseEnded extends Error {}

async function progress(
  database: PrismaClient,
  delivery: Delivery,
  state: 'COMPARING' | 'SCORING',
  processedSources: number,
) {
  const result = await database.analysisJob.updateMany({
    where: leased(delivery),
    data: {
      state,
      processedSources,
      leaseUntil: new Date(Date.now() + leaseDuration),
    },
  })
  if (!result.count) throw new LeaseEnded()
}

async function publish(
  database: PrismaClient,
  job: AnalysisJob,
  payload: SavedReport,
) {
  await database.$transaction(async (tx) => {
    const { count } = await tx.analysisJob.updateMany({
      where: {
        ...leased({ id: job.id, generation: job.generation }),
        state: 'SCORING',
        ...ownedAnalysis(job.ownerId),
      },
      data: {
        state:
          !payload.connected &&
          payload.sources.every(
            (source) =>
              source.coverage.exact === 'complete' &&
              source.coverage.nearExact === 'complete',
          )
            ? 'COMPLETE'
            : 'PARTIAL',
        leaseUntil: null,
      },
    })
    if (!count) return
    await tx.similarityReport.create({ data: { jobId: job.id, payload } })
  })
}

const offset = z.number().int().min(0).max(2_000_000)
const marker = z.tuple([offset, offset]).refine(([start, end]) => start < end)
const extraction = z.object({
  text: z.string().max(2_000_000),
  quotations: z.array(marker).max(100_000),
  bibliography: marker.nullable(),
})

async function referenceSource(
  database: PrismaClient,
  ownerId: string,
  versionId: string,
) {
  const version = await database.documentVersion.findFirst({
    where: versionScope({ ownerId, versionId }),
    select: {
      documentId: true,
      number: true,
      sha256: true,
      document: { select: { title: true } },
      extraction: { select: { profile: true, status: true, result: true } },
    },
  })
  if (version?.extraction?.status !== 'ready') return null
  const { text } = extraction.parse(version.extraction.result)
  return {
    text,
    textSha256: sha256(text),
    extractionProfile: version.extraction.profile,
    indexProfile: null,
    provenance: [
      {
        title: version.document.title,
        origin: 'DOCUMENT_VERSION' as const,
        license: null,
        fileSha256: version.sha256,
      },
    ],
    reference: {
      documentId: version.documentId,
      versionId,
      versionNumber: version.number,
    },
  }
}

function attachEvidence<T extends Result>(
  outcome: T,
  text: string,
  source: string,
  wordRanges: ScoreText['wordRanges'],
): Evidence<T> {
  if (outcome.submittedWordCount !== wordRanges.length)
    throw new ComparisonUnavailable()
  const matches = (outcome.matches as T['matches'][number][]).map((match) => {
    const leftCount =
      'wordCount' in match ? match.wordCount : match.submittedWordCount
    const rightCount =
      'wordCount' in match ? match.wordCount : match.sourceWordCount
    const first = wordRanges[match.submittedWordStart]
    const last = wordRanges[match.submittedWordStart + leftCount - 1]
    if (
      match.submitted[0] !== first?.[0] ||
      match.submitted[1] !== last?.[1] ||
      match.sourceWordStart + rightCount > outcome.sourceWordCount
    ) {
      throw new ComparisonUnavailable()
    }
    return {
      ...match,
      submittedEvidence: excerpt(text, match.submitted),
      sourceEvidence: excerpt(source, match.source),
    }
  })
  return { ...outcome, matches }
}

async function readEvidence<T extends Result>(
  compare: (submitted: string, source: string) => Promise<T | 'limit'>,
  text: string,
  source: string,
  wordRanges: ScoreText['wordRanges'],
): Promise<{ coverage: Outcome; result: Evidence<T> | null }> {
  try {
    const outcome = await compare(text, source)
    if (outcome === 'limit') return { coverage: 'input-limit', result: null }
    return {
      coverage:
        outcome.outputTruncated ||
        ('candidateSearchTruncated' in outcome &&
          outcome.candidateSearchTruncated)
          ? 'truncated'
          : 'complete',
      result: attachEvidence(outcome, text, source, wordRanges),
    }
  } catch (error) {
    if (!(error instanceof ComparisonUnavailable)) throw error
    return { coverage: 'unavailable', result: null }
  }
}

async function runAnalysis(
  database: PrismaClient,
  job: AnalysisJob & { references: { versionId: string }[] },
  client: ComparisonClient,
  stopping: () => boolean,
  discover?: ConnectedAnalysis,
) {
  const delivery = { id: job.id, generation: job.generation }
  const fail = async (reason: string) => {
    await database.analysisJob.updateMany({
      where: leased(delivery),
      data: { state: 'FAILED', reason, leaseUntil: null },
    })
  }
  const version = await database.documentVersion.findFirst({
    where: versionScope(job),
    select: {
      documentId: true,
      document: { select: { title: true } },
      sha256: true,
      extraction: true,
    },
  })
  if (version?.extraction?.status !== 'ready') return fail('INPUT_UNAVAILABLE')
  const { text, quotations, bibliography } = extraction.parse(
    version.extraction.result,
  )
  if (stopping()) throw new ComparisonUnavailable()
  const layout = await client.wordRanges(text)
  if (layout === 'limit') return fail('INPUT_LIMIT')
  let end = 0
  for (const word of layout.wordRanges) {
    validateRange(text, word)
    if (word[0] < end) throw new ComparisonUnavailable()
    end = word[1]
  }
  for (const quote of quotations) validateRange(text, quote)
  if (bibliography) validateRange(text, bibliography)
  const scoreText = { wordRanges: layout.wordRanges, quotations, bibliography }
  const sources: SourceEvidence[] = []
  type ExternalSource = Awaited<
    ReturnType<ConnectedAnalysis>
  >['sources'][number]
  const selected: {
    id: string
    document: boolean
    external?: ExternalSource
  }[] = [
    ...job.sourceIds.map((id) => ({ id, document: false })),
    ...job.references.map(({ versionId }) => ({
      id: versionId,
      document: true,
    })),
  ]
  const selection = connectedSettings.safeParse(job.connected).data
  let connected: ConnectedCoverage | undefined
  if (selection) {
    const allowed = async () =>
      !stopping() &&
      Boolean(
        await database.analysisJob.findFirst({
          where: { ...leased(delivery), ...ownedAnalysis(job.ownerId) },
          select: { id: true },
        }),
      )
    if (!(await allowed())) throw new LeaseEnded()
    if (!eligiblePhrase(text, selection.phrase, quotations, bibliography))
      return fail('INPUT_UNAVAILABLE')
    const abort = new AbortController()
    let checking = false
    const monitor = setInterval(() => {
      if (checking) return
      checking = true
      void allowed()
        .then(
          (valid) => {
            if (!valid) abort.abort()
          },
          () => abort.abort(),
        )
        .finally(() => {
          checking = false
        })
    }, 500)
    monitor.unref()
    try {
      const external = await discover?.(
        selection,
        abort.signal,
        allowed,
        20 - selected.length,
      )
      connected = external?.coverage ?? {
        providers: selection.providers.map((provider) => ({
          provider,
          status: 'disabled',
          requests: 0,
          candidates: 0,
        })),
        sources: [],
        comparedSources: 0,
      }
      for (const source of external?.sources ?? [])
        selected.push({ id: source.id, document: false, external: source })
    } finally {
      clearInterval(monitor)
    }
    if (!(await allowed())) throw new LeaseEnded()
  }
  for (const { id: sourceId, document, external } of selected) {
    if (stopping()) throw new ComparisonUnavailable()
    await progress(database, delivery, 'COMPARING', sources.length)
    const source =
      external ??
      (document
        ? await referenceSource(database, job.ownerId, sourceId)
        : await database.sourceDocument.findFirst({
            where: { id: sourceId, ...sourceScope(job.ownerId) },
            select: {
              text: true,
              textSha256: true,
              extractionProfile: true,
              indexProfile: true,
              provenance: {
                orderBy: [{ createdAt: 'asc' }, { id: 'asc' }],
                take: 1,
                select: {
                  title: true,
                  origin: true,
                  license: true,
                  fileSha256: true,
                },
              },
            },
          }))
    if (!source) {
      sources.push({
        sourceId,
        textSha256: null,
        extractionProfile: null,
        indexProfile: null,
        provenance: null,
        exact: null,
        nearExact: null,
        coverage: { exact: 'unavailable', nearExact: 'unavailable' },
      })
      continue
    }
    const exact = await readEvidence(
      client.exact,
      text,
      source.text,
      layout.wordRanges,
    )
    if (stopping()) throw new ComparisonUnavailable()
    await progress(database, delivery, 'COMPARING', sources.length)
    const near = await readEvidence(
      client.nearExact,
      text,
      source.text,
      layout.wordRanges,
    )
    sources.push({
      sourceId,
      textSha256: source.textSha256,
      extractionProfile: source.extractionProfile,
      indexProfile: source.indexProfile,
      provenance: source.provenance[0] ?? null,
      ...('reference' in source ? { reference: source.reference } : {}),
      ...(external ? { external: external.external } : {}),
      exact: exact.result,
      nearExact: near.result,
      coverage: { exact: exact.coverage, nearExact: near.coverage },
    })
    if (external && connected && (exact.result || near.result))
      connected.comparedSources++
  }
  if (
    !connected &&
    sources.every(
      (source) =>
        source.coverage.exact === 'unavailable' &&
        source.coverage.nearExact === 'unavailable',
    )
  )
    throw new ComparisonUnavailable()
  await progress(database, delivery, 'SCORING', sources.length)
  const settings = scoreFilters.parse(job.settings)
  await publish(database, job, {
    profile: 'local-similarity-report-v1',
    documentId: version.documentId,
    versionId: job.versionId,
    submittedTitle: version.document.title,
    submittedFileSha256: version.sha256,
    extractionProfile: version.extraction.profile,
    algorithms: {
      exact: 'exact-alignment-v2',
      nearExact: 'near-exact-alignment-v1',
    },
    settings,
    scoreText,
    sources,
    ...(connected ? { connected } : {}),
    initialScore: calculateSimilarity(scoreText, sources, settings),
    coverage: {
      requestedSources: sources.length,
      comparedSources: sources.filter(
        (source) => source.exact || source.nearExact,
      ).length,
      completeSources: sources.filter(
        (source) =>
          source.coverage.exact === 'complete' &&
          source.coverage.nearExact === 'complete',
      ).length,
    },
  })
}

export async function processDelivery(
  database: PrismaClient,
  client: ComparisonClient,
  delivery: Delivery,
  stopping = () => false,
  discover?: ConnectedAnalysis,
) {
  const { count } = await database.analysisJob.updateMany({
    where: { ...delivery, state: 'QUEUED', availableAt: { lte: new Date() } },
    data: {
      state: 'PREPARING',
      attempt: { increment: 1 },
      reason: null,
      leaseUntil: new Date(Date.now() + leaseDuration),
    },
  })
  if (!count) return
  const job = await database.analysisJob.findFirst({
    where: leased(delivery),
    include: {
      references: {
        select: { versionId: true },
        orderBy: { versionId: 'asc' },
      },
    },
  })
  if (!job) return
  try {
    await runAnalysis(database, job, client, stopping, discover)
  } catch (error) {
    if (error instanceof LeaseEnded) return
    const retry = job.connected === null && job.attempt < maxAttempts
    await database.analysisJob.updateMany({
      where: leased(delivery),
      data: retry
        ? {
            state: 'QUEUED',
            generation: { increment: 1 },
            leaseUntil: null,
            processedSources: 0,
            availableAt: new Date(Date.now() + 2000 * job.attempt),
            reason: 'ANALYSIS_UNAVAILABLE',
          }
        : { state: 'FAILED', leaseUntil: null, reason: 'ANALYSIS_UNAVAILABLE' },
    })
  }
}
