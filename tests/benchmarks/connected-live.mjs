import assert from 'node:assert/strict'
import console from 'node:console'
import { createHash } from 'node:crypto'
import { mkdir, readFile, writeFile } from 'node:fs/promises'
import { performance } from 'node:perf_hooks'
import process from 'node:process'
import { setTimeout } from 'node:timers/promises'
import { URL } from 'node:url'
import { loadConfig } from '../../apps/api/dist/config.js'
import { createDiscoveryRuntime } from '../../apps/api/dist/discovery-runtime.js'
import {
  permittedArticle,
  retrieveEuropePmcArticle,
} from '../../apps/api/dist/europe-pmc.js'
import { publicRetrieval } from '../../apps/api/dist/public-retrieval.js'
import {
  fixtureComparison,
  fixtureExtraction,
} from '../fixtures/analysis-worker.mjs'

const { AbortSignal } = globalThis

if (process.argv[2] !== '--live') {
  console.log('Pass --live to send the frozen public queries to Europe PMC.')
  process.exit(0)
}

const provider = 'europe-pmc'
const manifest = await readFile(
  new URL('../fixtures/similarity/connected-live.json', import.meta.url),
)
const { profile, cases } = JSON.parse(manifest)
assert.ok(
  cases.length >= 20 &&
    new Set(cases.map(({ id }) => id)).size === cases.length,
)
assert.ok(
  cases.every(({ id, phrase }) => /^PMC\d+$/u.test(id) && phrase.length <= 120),
)
const config = loadConfig({
  TEXTORA_CONNECTED_DISCOVERY: 'true',
  TEXTORA_EUROPE_PMC_ENABLED: 'true',
  TEXTORA_DISCOVERY_CANDIDATES_PER_REQUEST: '10',
}).discovery
let nextRequest = 0
let spent = 0
const runtime = createDiscoveryRuntime(
  config,
  globalThis.fetch,
  async (_provider, ceiling, charge) => {
    if (Date.now() < nextRequest || spent + charge > ceiling) return undefined
    spent += charge
    return async (actual, delay) => {
      spent += actual - charge
      nextRequest = Date.now() + Math.max(1000, delay)
    }
  },
)
const retrieve = publicRetrieval()

async function alignment(text) {
  const { wordRanges = [] } = await fixtureComparison.wordRanges(text)
  if (wordRanges.length < 18) return false
  const start = wordRanges[0][0]
  const end = wordRanges[17][1]
  const submitted = text.slice(start, end)
  const result = await fixtureComparison.exact(submitted, text)
  return (
    result.matches?.some(
      (match) =>
        match.wordCount === 18 &&
        match.submitted[0] === 0 &&
        match.submitted[1] === submitted.length &&
        match.source[0] === start &&
        match.source[1] === end &&
        text.slice(...match.source) === submitted,
    ) ?? false
  )
}

const results = []
for (const { id, phrase } of cases) {
  const wait = Math.max(0, nextRequest - Date.now())
  if (wait > 30_000) {
    results.push({ id, rank: null, search: 'provider-backoff' })
    continue
  }
  await setTimeout(wait)
  const started = performance.now()
  const result = await runtime
    .startJob({
      hasConsent: (id, operation) => id === provider && operation === 'search',
    })
    .run(provider, { operation: 'search', query: phrase })
  const index = result.candidates.findIndex(
    ({ evidence }) => evidence.identifier === id,
  )
  const row = {
    id,
    rank: index === -1 ? null : index + 1,
    search: result.status,
    httpStatus: result.httpStatus,
    requests: result.requestsSent,
    searchMs: Math.round(performance.now() - started),
  }
  const candidate = result.candidates[index]
  if (
    candidate &&
    permittedArticle(candidate) &&
    nextRequest - Date.now() <= 30_000
  ) {
    await setTimeout(Math.max(0, nextRequest - Date.now()))
    const began = performance.now()
    const outcome = await retrieveEuropePmcArticle(
      candidate,
      retrieve,
      fixtureExtraction,
      AbortSignal.timeout(18_000),
    )
    nextRequest = Date.now() + Math.max(1000, outcome.retryAfterMs ?? 0)
    row.retrieval = outcome.status
    row.retrievalHttpStatus = outcome.httpStatus
    row.retrievalMs = Math.round(performance.now() - began)
    if (outcome.status === 'retrieved') {
      row.license = outcome.source.license
      row.contentSha256 = outcome.source.contentSha256
      row.aligned = await alignment(outcome.source.text)
    }
  }
  results.push(row)
  console.log(
    `${id} rank ${row.rank ?? 'miss'} (${row.search}) ${row.retrieval ?? ''}`,
  )
}
const ranks = results.flatMap(({ rank }) => (rank === null ? [] : [rank]))
const recognized = ranks.length
const aligned = results.filter((result) => result.aligned).length
const searchTimes = results
  .flatMap((row) => row.searchMs ?? [])
  .sort((a, b) => a - b)
const percentile = (p) =>
  searchTimes[Math.ceil(searchTimes.length * p) - 1] ?? null
const report = {
  profile,
  measuredAt: new Date().toISOString(),
  manifestSha256: createHash('sha256').update(manifest).digest('hex'),
  sources: cases.length,
  recognized,
  recallAt10: recognized / cases.length,
  meanReciprocalRank:
    ranks.reduce((sum, rank) => sum + 1 / rank, 0) / cases.length,
  retrievalsAttempted: results.filter((row) => row.retrieval).length,
  retrieved: results.filter((row) => row.retrieval === 'retrieved').length,
  aligned,
  searchLatencyMs: { p50: percentile(0.5), p95: percentile(0.95) },
  passed: recognized / cases.length >= 0.7 && aligned >= 1,
}
const output = new URL('../../test-results/', import.meta.url)
await mkdir(output, { recursive: true })
await writeFile(
  new URL('connected-live.json', output),
  JSON.stringify({ ...report, results }, null, 2) + '\n',
)
console.log(JSON.stringify(report, null, 2))
if (!report.passed) process.exitCode = 1
