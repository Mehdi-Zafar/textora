import { fireEvent, screen, within } from '@testing-library/react'
import { expect, test, vi } from 'vitest'
import type { AnalysisFilters, ReportComparison } from '../src/analysis-api'
import type {
  ReaderMatch,
  ReportSource,
  ViewSource,
} from '../src/report-view-api'
import { renderApp } from './renderApp'

const user = {
  id: 'dd2fcda1-bd41-4736-9ca0-2e1639c2daf6',
  email: 'reader@example.test',
}
const submissionId = 'ad492a4c-ed65-4c69-b301-4caadec699bd'
const versionId = 'b7bc5dbe-c02f-4559-83fd-d3f2bfc31433'
const referenceVersionId = '28a415cd-c2bc-4389-b2af-25cacbce69cf'
const sourceId = '8e082d54-fca3-41b5-b377-c51082253259'
const jobId = 'c4391e9e-677a-412a-a6e3-f6dc4e16ffa4'
const date = '2026-12-12T12:00:00.000Z'
const submission = {
  id: submissionId,
  title: 'Research paper',
  createdAt: date,
  version: {
    id: versionId,
    number: 1,
    mediaType: 'text/plain',
    sizeBytes: 200,
    createdAt: date,
    analysisReady: true,
  },
}
const reference = {
  ...submission,
  id: 'e160f234-a9cb-4c62-a428-8892685cfa97',
  title: 'Reference draft',
  version: { ...submission.version, id: referenceVersionId },
}
const job = {
  jobId,
  documentId: submissionId,
  documentTitle: submission.title,
  versionId,
  versionNumber: 1,
  sourceIds: [sourceId],
  referenceVersionIds: [referenceVersionId],
  state: 'queued',
  processedSources: 0,
  attempt: 0,
  reason: null,
  createdAt: date,
  updatedAt: date,
}
const settings = {
  matchTypes: ['exact', 'near-exact'],
  minimumMatchWords: 7,
  excludeQuotations: true,
  excludeBibliography: false,
  excludedSourceIds: [],
}

test('validates, keeps mixed references, and queues the selected versions and settings', async () => {
  const create = vi.fn<typeof fetch>(() =>
    Promise.resolve(Response.json(job, { status: 202 })),
  )
  renderApp(`/analysis/new?documentId=${submissionId}`, (input, options) => {
    const url = String(input)
    if (url.endsWith('/auth/me'))
      return Promise.resolve(Response.json({ user }))
    if (url.endsWith('/analysis-jobs/providers'))
      return Promise.resolve(Response.json({ providers: [] }))
    if (url.endsWith(`/documents/${submissionId}`))
      return Promise.resolve(Response.json({ document: submission }))
    if (url.includes('/documents?q='))
      return Promise.resolve(
        Response.json({ documents: [submission, reference], nextCursor: null }),
      )
    if (url.endsWith('/sources'))
      return Promise.resolve(
        Response.json({
          sources: [{ id: sourceId, provenance: [{ title: 'Journal notes' }] }],
          nextCursor: null,
        }),
      )
    if (options?.method === 'POST' && url.endsWith('/analysis-jobs'))
      return create(input, options)
    return Promise.resolve(Response.json(job))
  })
  await screen.findByRole(
    'heading',
    { name: 'New analysis' },
    { timeout: 4000 },
  )
  const queue = screen.getByRole('button', { name: 'Queue analysis' })
  const libraries = await screen.findByRole('list', {
    name: 'Library references',
  })
  expect(
    within(libraries).getByRole<HTMLInputElement>('checkbox', {
      name: /Research paper/,
    }).disabled,
  ).toBe(true)
  fireEvent.click(queue)
  await screen.findByText('Select at least one reference.')
  expect(create).not.toHaveBeenCalled()
  fireEvent.click(
    within(libraries).getByRole('checkbox', { name: /Reference draft/ }),
  )
  fireEvent.click(screen.getByRole('radio', { name: 'Private sources' }))
  fireEvent.click(
    await screen.findByRole('checkbox', { name: 'Journal notes' }),
  )
  fireEvent.change(screen.getByLabelText('Minimum match length (words)'), {
    target: { value: '4' },
  })
  fireEvent.click(queue)
  await screen.findByText(
    'Enter a minimum match length from 5 to 50,000 words.',
  )
  expect(create).not.toHaveBeenCalled()
  fireEvent.change(screen.getByLabelText('Minimum match length (words)'), {
    target: { value: '7' },
  })
  fireEvent.click(screen.getByLabelText('Exclude quotations'))
  fireEvent.click(queue)
  await screen.findByRole(
    'heading',
    { name: 'Analysis progress' },
    { timeout: 4000 },
  )
  expect(create).toHaveBeenCalledTimes(1)
  const [, options] = create.mock.calls[0]!
  expect(JSON.parse(String(options?.body))).toEqual({
    documentId: submissionId,
    versionId,
    sourceIds: [sourceId],
    referenceVersionIds: [referenceVersionId],
    filters: settings,
  })
})

test('rejects a queue request visibly and preserves the chosen references', async () => {
  const create = vi
    .fn<typeof fetch>()
    .mockResolvedValue(new Response(null, { status: 422 }))
  renderApp(`/analysis/new?documentId=${submissionId}`, (input, options) => {
    const url = String(input)
    if (url.endsWith('/auth/me'))
      return Promise.resolve(Response.json({ user }))
    if (url.endsWith('/analysis-jobs/providers'))
      return Promise.resolve(Response.json({ providers: [] }))
    if (url.endsWith(`/documents/${submissionId}`))
      return Promise.resolve(Response.json({ document: submission }))
    if (url.includes('/documents?q='))
      return Promise.resolve(
        Response.json({ documents: [reference], nextCursor: null }),
      )
    if (options?.method === 'POST' && url.endsWith('/analysis-jobs'))
      return create(input, options)
    return Promise.resolve(new Response(null, { status: 404 }))
  })
  fireEvent.click(
    await screen.findByRole('checkbox', { name: /Reference draft/ }),
  )
  fireEvent.click(screen.getByRole('button', { name: 'Queue analysis' }))
  await screen.findByText(
    'A selected document or source is unavailable. Check your selection and try again.',
  )
  expect(
    screen.getByRole<HTMLInputElement>('checkbox', { name: /Reference draft/ })
      .checked,
  ).toBe(true)
  const [, options] = create.mock.calls[0]!
  expect(JSON.parse(String(options?.body))).toMatchObject({
    documentId: submissionId,
    versionId,
    sourceIds: [],
    referenceVersionIds: [referenceVersionId],
  })
})

test('connected analysis sends only the phrase approved for the selected provider', async () => {
  const queued = {
    ...job,
    connected: true,
    sourceIds: [],
    referenceVersionIds: [],
  }
  const create = vi
    .fn<typeof fetch>()
    .mockResolvedValue(Response.json(queued, { status: 202 }))
  renderApp(`/analysis/new?documentId=${submissionId}`, (input, options) => {
    const url = String(input)
    if (url.endsWith('/auth/me'))
      return Promise.resolve(Response.json({ user }))
    if (url.endsWith('/analysis-jobs/providers'))
      return Promise.resolve(Response.json({ providers: ['europe-pmc'] }))
    if (url.endsWith(`/documents/${submissionId}`))
      return Promise.resolve(Response.json({ document: submission }))
    if (url.includes('/documents?q='))
      return Promise.resolve(Response.json({ documents: [], nextCursor: null }))
    if (options?.method === 'POST' && url.endsWith('/analysis-jobs'))
      return create(input, options)
    return Promise.resolve(Response.json(queued))
  })
  fireEvent.click(await screen.findByRole('checkbox', { name: 'Europe PMC' }))
  const input = screen.getByLabelText('Exact phrase to send')
  const approval = screen.getByRole<HTMLInputElement>('checkbox', {
    name: /I approve sending/,
  })
  fireEvent.change(input, { target: { value: 'first suggested phrase' } })
  fireEvent.click(approval)
  fireEvent.change(input, { target: { value: 'wetland field observations' } })
  expect(approval.checked).toBe(false)
  const queue = screen.getByRole('button', { name: 'Queue analysis' })
  fireEvent.click(queue)
  await screen.findByText(
    'Enter and approve an exact phrase of three to twelve words from the submission.',
  )
  expect(create).not.toHaveBeenCalled()
  fireEvent.click(approval)
  fireEvent.click(queue)
  await screen.findByText('0 sources processed')
  expect(create).toHaveBeenCalledTimes(1)
  expect(JSON.parse(String(create.mock.calls[0]?.[1]?.body))).toMatchObject({
    documentId: submissionId,
    versionId,
    sourceIds: [],
    referenceVersionIds: [],
    connected: {
      consent: true,
      phrase: 'wetland field observations',
      providers: ['europe-pmc'],
    },
  })
})

test('polls recorded progress and links to a partial report', async () => {
  let reads = 0
  renderApp(`/analysis/${jobId}`, (input) =>
    Promise.resolve(
      String(input).endsWith('/auth/me')
        ? Response.json({ user })
        : Response.json({
            ...job,
            state: ++reads === 1 ? 'comparing' : 'partial',
            processedSources: reads === 1 ? 1 : 2,
            attempt: 1,
          }),
    ),
  )
  await screen.findByLabelText('1 of 2 references processed')
  const link = await screen.findByRole(
    'link',
    { name: 'Open report' },
    { timeout: 4000 },
  )
  expect(link.getAttribute('href')).toBe(`/analysis/${jobId}/report`)
  expect(
    screen.getByText(
      'The saved report includes available evidence and records gaps in coverage.',
    ),
  ).toBeTruthy()
})

test('cancels active work and retries the same job after cancellation', async () => {
  let current = { ...job, state: 'comparing' }
  const actions: string[] = []
  renderApp(`/analysis/${jobId}`, (input) => {
    const url = String(input)
    if (url.endsWith('/auth/me'))
      return Promise.resolve(Response.json({ user }))
    if (url.endsWith('/cancel')) {
      actions.push('cancel')
      current = { ...current, state: 'canceled' }
    }
    if (url.endsWith('/retry')) {
      actions.push('retry')
      current = { ...current, state: 'queued' }
    }
    return Promise.resolve(
      Response.json(current, { status: url.endsWith('/retry') ? 202 : 200 }),
    )
  })
  fireEvent.click(
    await screen.findByRole('button', { name: 'Cancel analysis' }),
  )
  fireEvent.click(await screen.findByRole('button', { name: 'Retry analysis' }))
  await screen.findByText('Queued', { selector: '[role=status] span' })
  expect(actions).toEqual(['cancel', 'retry'])
})

test('shows the failure reason and refreshes when another request already retried the job', async () => {
  let current = {
    ...job,
    state: 'failed',
    reason: 'WORKER_INTERRUPTED' as string | null,
  }
  renderApp(`/analysis/${jobId}`, (input) => {
    const url = String(input)
    if (url.endsWith('/auth/me'))
      return Promise.resolve(Response.json({ user }))
    if (url.endsWith('/retry')) {
      current = { ...current, state: 'queued', reason: null }
      return Promise.resolve(new Response(null, { status: 409 }))
    }
    return Promise.resolve(Response.json(current))
  })
  await screen.findByText('The worker was interrupted.')
  fireEvent.click(screen.getByRole('button', { name: 'Retry analysis' }))
  await screen.findByText(
    'The analysis changed while the request was being sent. Review the refreshed status.',
  )
  await screen.findByText('Queued', { selector: '[role=status] span' })
})

const savedReport = {
  ...job,
  status: 'partial',
  settings,
  score: {
    profile: 'lexical-score-v1',
    status: 'available',
    totalWords: 62,
    eligibleWords: 50,
    comparableSources: 1,
    exactWords: 18,
    nearExactWords: 2,
    matchedWords: 20,
    percentage: 40,
  },
  coverage: {
    requestedSources: 2,
    comparedSources: 1,
    completeSources: 0,
    matchedSources: 1,
    exact: { complete: 1, truncated: 0, limited: 0, unavailable: 1 },
    nearExact: { complete: 0, truncated: 1, limited: 1, unavailable: 0 },
  },
}

test('shows the saved score, exact and near-exact counts, settings and incomplete coverage', async () => {
  renderReportEvidence('Report text', [])
  expect(await screen.findByText('40%')).toBeTruthy()
  expect(screen.getByText('20 of 50 eligible words matched.')).toBeTruthy()
  expect(screen.getByText('Exact words').nextElementSibling?.textContent).toBe(
    '18',
  )
  expect(
    screen.getByText('Near-exact words').nextElementSibling?.textContent,
  ).toBe('2')
  expect(
    screen.getByText('Sources with matches').nextElementSibling?.textContent,
  ).toBe('1')
  expect(
    (
      await screen.findByRole<HTMLInputElement>('spinbutton', {
        name: 'Minimum match length (words)',
      })
    ).value,
  ).toBe('7')
  expect(
    screen.getByRole<HTMLInputElement>('checkbox', {
      name: 'Exclude quotations',
    }).checked,
  ).toBe(true)
  expect(
    screen.getByRole('heading', { name: 'Near-exact comparison' }),
  ).toBeTruthy()
})

test('distinguishes unavailable similarity from a real zero', async () => {
  renderApp(`/analysis/${jobId}/report`, (input) =>
    Promise.resolve(
      Response.json(
        String(input).endsWith('/auth/me')
          ? { user }
          : {
              ...savedReport,
              score: {
                ...savedReport.score,
                status: 'no-coverage',
                comparableSources: 0,
                exactWords: 0,
                nearExactWords: 0,
                matchedWords: 0,
                percentage: null,
              },
            },
      ),
    ),
  )
  await screen.findByText(
    'No comparable source coverage is available under the saved settings.',
  )
  expect(screen.queryByText('0%')).toBeNull()
})

test('renders a real zero when a selected source was comparable but yielded no matches', async () => {
  renderApp(`/analysis/${jobId}/report`, (input) =>
    Promise.resolve(
      Response.json(
        String(input).endsWith('/auth/me')
          ? { user }
          : {
              ...savedReport,
              status: 'complete',
              score: {
                ...savedReport.score,
                exactWords: 0,
                nearExactWords: 0,
                matchedWords: 0,
                percentage: 0,
              },
            },
      ),
    ),
  )
  expect(await screen.findByText('0%')).toBeTruthy()
  expect(screen.getByText('0 of 50 eligible words matched.')).toBeTruthy()
})

test('shows optional semantic excerpts with separate coverage and keeps the verified score', async () => {
  const review = vi.fn(() =>
    Promise.resolve(
      Response.json({
        jobId,
        profile: 'minilm-fp32',
        minimumCosine: 0.8,
        topK: 12,
        coverage: {
          requestedSources: 2,
          indexedSources: 1,
          comparedSources: 1,
          indexedWindows: 5,
          truncatedSources: 1,
          queryWindows: 3,
          queryTruncated: false,
        },
        candidates: [
          {
            sourceId,
            sourceTextSha256: 'a'.repeat(64),
            cosine: 0.91,
            provenance: {
              title: 'Field log',
              license: 'CC0',
              origin: 'PASTED_TEXT',
            },
            submitted: {
              range: [42, 54],
              text: 'Sample notes',
              truncated: false,
            },
            source: {
              range: [24, 66],
              text: 'Nearby observations',
              truncated: true,
            },
          },
        ],
      }),
    ),
  )
  renderApp(`/analysis/${jobId}/report`, (input, options) => {
    const url = String(input)
    if (url.endsWith('/auth/me'))
      return Promise.resolve(Response.json({ user }))
    if (url.endsWith('/report/overview'))
      return Promise.resolve(
        Response.json({ ...savedReport, semanticAvailable: true }),
      )
    if (
      url.endsWith('/report/semantic-candidates') &&
      options?.method === 'POST'
    )
      return review()
    return Promise.resolve(new Response(null, { status: 503 }))
  })
  const button = await screen.findByRole('button', {
    name: 'Find semantic candidates',
  })
  expect(review).not.toHaveBeenCalled()
  fireEvent.click(button)
  await screen.findByText('Nearby observations…')
  expect(screen.getByText('40%')).toBeTruthy()
  expect(
    screen.getByText(/3 submission windows against 1 of 2 selected sources/),
  ).toBeTruthy()
  expect(screen.getByText('CC0')).toBeTruthy()
})

const savedSource: ReportSource = {
  sourceId,
  provenance: {
    title: 'Field notes',
    origin: 'PASTED_TEXT',
    license: 'CC BY 4.0',
  },
  coverage: { exact: 'complete', nearExact: 'truncated' },
  excluded: false,
  matchedWords: 3,
  matches: [],
}

function viewSources(sources: ReportSource[]): ViewSource[] {
  return sources.map((source) => ({
    ...source,
    matches: source.matches.map((match, matchIndex) => ({
      ...match,
      matchIndex,
      highlights: [match.submitted],
      focusStart: match.submitted[0],
    })),
  }))
}

function renderReportEvidence(
  text: string,
  sources: ReportSource[],
  retry = false,
  comparison?: (index: number) => Response,
  changeFilters?: (filters: AnalysisFilters) => Response,
  review?: (url: string, init?: RequestInit) => Response | undefined,
) {
  let attempts = 0
  renderApp(`/analysis/${jobId}/report`, (input, init) => {
    const url = String(input)
    if (url.endsWith('/auth/me'))
      return Promise.resolve(Response.json({ user }))
    if (url.endsWith('/report/overview'))
      return Promise.resolve(Response.json(savedReport))
    const reviewResponse = review?.(url, init)
    if (reviewResponse) return Promise.resolve(reviewResponse)
    if (url.endsWith('/report/view')) {
      if (init?.method === 'POST' && changeFilters)
        return Promise.resolve(changeFilters(JSON.parse(String(init.body))))
      if (retry && attempts++ === 0)
        return Promise.resolve(new Response(null, { status: 503 }))
      return Promise.resolve(
        Response.json({
          jobId,
          documentId: submissionId,
          versionId,
          sources: viewSources(sources),
          filters: settings,
          score: savedReport.score,
          excludedRanges: [],
        }),
      )
    }
    const detail = /\/matches\/(\d+)$/u.exec(url)
    if (detail && comparison)
      return Promise.resolve(comparison(Number(detail[1])))
    if (
      url.endsWith(`/documents/${submissionId}/versions/${versionId}/preview`)
    )
      return Promise.resolve(
        Response.json({
          preview: text
            ? {
                status: 'ready',
                text,
                pages: [],
                statistics: { words: 7, characters: text.length },
              }
            : { status: 'unavailable' },
        }),
      )
    return Promise.resolve(new Response(null, { status: 404 }))
  })
}

async function openReview(label: string) {
  const summary = await screen.findByText(label, { selector: 'summary' })
  const details = summary.closest('details')!
  details.open = true
  fireEvent(details, new Event('toggle'))
}

test.each([
  {
    status: 'unavailable',
    reason: 'independent-evaluation-pending',
    message:
      'AI writing assessment is unavailable pending independent evaluation.',
  },
  {
    status: 'unsupported',
    reason: 'unsupported-format',
    message: 'This document format is outside the assessed scope.',
  },
  {
    status: 'uncertain',
    reason: null,
    message: 'The eligible passages yielded uncertain results.',
  },
  { status: 'available', reason: null, message: 'Elevated indicator' },
])(
  'renders $status assessment without an authorship ruling',
  async ({ status, reason, message }) => {
    const text = '📚 The text belongs to the submitted version.'
    const eligible = status === 'available' || status === 'uncertain'
    const start = text.indexOf('The text')
    renderReportEvidence(text, [], false, undefined, undefined, (url) =>
      url.endsWith('/report/ai-assessment')
        ? Response.json({
            jobId,
            documentId: submissionId,
            versionId,
            status,
            reason,
            profile: 'english-passages-v1',
            model: 'Tamarillo Tiny INT8',
            revision: 'acfef1ee789731ef2d292f3b1e3bedb1f5f2ec07',
            coverage: eligible
              ? {
                  totalUtf16: text.length,
                  reviewedUtf16: text.length,
                  scoredUtf16: text.length - start,
                  truncated: false,
                }
              : null,
            passages: eligible
              ? [
                  {
                    range: [start, text.length],
                    tokenCount: 160,
                    reason: null,
                    state: status === 'available' ? 'elevated' : 'uncertain',
                  },
                ]
              : [],
          })
        : undefined,
    )
    await openReview('AI writing assessment')
    await screen.findByText(message, { exact: status !== 'available' })
    if (eligible) {
      expect(screen.getByText(/Tamarillo Tiny INT8/u)).toBeTruthy()
      fireEvent.click(
        screen.getByRole('button', { name: 'Locate assessment passage 1' }),
      )
      expect(document.activeElement?.textContent).toBe(text.slice(start))
    } else {
      expect(
        screen.queryByRole('button', { name: /Locate assessment passage/u }),
      ).toBeNull()
    }
  },
)

test('reviews citation findings, focuses original Unicode evidence and approves the exact DOI', async () => {
  const text = `${'a'.repeat(20_000)}📚 [1].\r\nReferences\r\n[1] Café author, Field notes.`
  const citation = text.indexOf('[1]')
  const reference = text.lastIndexOf('[1]')
  const approve = vi.fn<(input?: RequestInit) => void>()
  const requests = vi.fn<(url: string) => void>()
  const identity = { jobId, versionId, documentId: submissionId }
  const doi = '10.1234/notes'
  const metadataUrl = `https://api.crossref.org/v1/works/${doi}`
  renderReportEvidence(text, [], false, undefined, undefined, (url, init) => {
    if (url.includes('/citation-links?')) {
      requests(url)
      return Response.json({
        ...identity,
        status: 'available',
        bibliographySection: [reference - 12, text.length],
        truncated: true,
        citationCount: 26,
        referenceCount: 1,
        citationCounts: {
          linked: 1,
          missing: 0,
          ambiguous: 0,
          unresolved: 25,
          partial: 0,
        },
        referenceCounts: {
          linked: 1,
          ambiguous: 0,
          unused: 0,
          unresolved: 0,
          unparsed: 0,
          duplicateEntries: 0,
        },
        nextCitationOffset: url.includes('citationOffset=0') ? 25 : null,
        nextReferenceOffset: null,
        citations: [
          {
            citationIndex: 0,
            range: [citation, citation + 3],
            status: 'linked',
            targets: [
              {
                counts: { linked: 1, missing: 0, ambiguous: 0, unresolved: 0 },
                candidates: [
                  { referenceIndex: 0, range: [reference, text.length] },
                ],
                unmatchedNumbers: [],
                detailsTruncated: false,
              },
            ],
          },
        ],
        references: [
          {
            referenceIndex: 0,
            range: [reference, text.length],
            status: 'linked',
            duplicateKey: false,
          },
        ],
      })
    }
    if (!url.endsWith('/references/0/verification')) return
    const checked = init?.method === 'POST'
    if (checked) approve(init)
    return Response.json({
      ...identity,
      referenceIndex: 0,
      doi,
      providerEnabled: true,
      result: {
        status: checked ? 'verified' : 'not-checked',
        reason: null,
        lookup: null,
        title: null,
        authors: null,
        evidence: checked
          ? {
              metadataUrl,
              observedAt: date,
              title: 'Field notes',
              authors: ['Café author'],
            }
          : null,
      },
    })
  })
  await openReview('Citation review')
  await screen.findByText(
    'Some citations or references exceeded the extraction limits.',
  )
  const locate = await screen.findByRole('button', {
    name: 'Locate citation 1',
  })
  fireEvent.click(locate)
  expect(document.activeElement?.textContent).toBe('[1]')
  expect(screen.getByText('Part 2 of 2')).toBeTruthy()
  fireEvent.click(screen.getByRole('button', { name: 'Next citations' }))
  await screen.findByRole('button', { name: 'Previous citations' })
  expect(requests.mock.calls.at(-1)?.[0]).toContain(
    'citationOffset=25&referenceOffset=0',
  )
  fireEvent.click(
    screen.getByRole('button', { name: 'Verification for reference 1' }),
  )
  const send = await screen.findByRole('button', {
    name: 'Send DOI to Crossref',
  })
  expect(screen.getByText(doi)).toBeTruthy()
  expect(approve).not.toHaveBeenCalled()
  fireEvent.click(send)
  const evidence = await screen.findByRole('link', { name: /Crossref record/u })
  expect(evidence.getAttribute('href')).toBe(metadataUrl)
  expect(JSON.parse(String(approve.mock.calls[0]?.[0]?.body))).toEqual({
    doi,
    provider: 'crossref',
    consent: true,
  })
})

test('groups grammar and spelling feedback and focuses its original passage', async () => {
  const text = '📚 We is ready to discuss a diferent plan.'
  const grammar = text.indexOf('is')
  const spelling = text.indexOf('diferent')
  renderReportEvidence(text, [], false, undefined, undefined, (url) =>
    url.endsWith('/report/writing')
      ? Response.json({
          jobId,
          documentId: submissionId,
          versionId,
          status: 'available',
          truncated: true,
          metrics: {
            words: 8,
            distinctWords: 8,
            uniqueWords: 8,
            sentences: 1,
            paragraphs: 1,
            averageWordsPerSentence: 8,
            averageWordsPerParagraph: 8,
            longestSentenceWords: 8,
            fleschReadingEase: 72,
            fleschKincaidGrade: 4,
            repeatedWords: [],
          },
          suggestions: [
            {
              category: 'grammar',
              rule: 'subject-verb-agreement',
              range: [grammar, grammar + 2],
              replacement: 'are',
              message: 'Check agreement.',
            },
            {
              category: 'spelling',
              rule: 'dictionary-spelling',
              range: [spelling, spelling + 8],
              replacement: 'different',
              message: 'Check this spelling.',
            },
          ],
        })
      : undefined,
  )
  await openReview('Writing feedback')
  await screen.findByText('Some suggestions exceeded the review limits.')
  expect(
    screen.getByText('Flesch Reading Ease').nextElementSibling?.textContent,
  ).toBe('72')
  const spellingGroup = screen.getByRole('region', {
    name: 'Spelling suggestions',
  })
  fireEvent.click(
    within(spellingGroup).getByRole('button', {
      name: 'Locate spelling suggestion 1',
    }),
  )
  expect(document.activeElement?.textContent).toBe('diferent')
  fireEvent.click(
    screen.getByRole('button', { name: 'Locate grammar suggestion 1' }),
  )
  expect(document.activeElement?.textContent).toBe('is')
  expect(screen.getByLabelText('Extracted submission text').textContent).toBe(
    text,
  )
})

test('keeps citation unavailability and retriable writing errors distinct from an empty review', async () => {
  let writingAttempts = 0
  renderReportEvidence('📚 123', [], false, undefined, undefined, (url) => {
    const identity = { jobId, documentId: submissionId, versionId }
    if (url.includes('/citation-links?'))
      return Response.json({
        ...identity,
        status: 'unavailable',
        bibliographySection: null,
        truncated: false,
        citationCount: 0,
        referenceCount: 0,
        citationCounts: null,
        referenceCounts: null,
        nextCitationOffset: null,
        nextReferenceOffset: null,
        citations: [],
        references: [],
      })
    if (url.endsWith('/report/writing'))
      return writingAttempts++ === 0
        ? new Response(null, { status: 503 })
        : Response.json({
            ...identity,
            status: 'empty',
            truncated: false,
            metrics: null,
            suggestions: [],
          })
  })
  await openReview('Citation review')
  await screen.findByText(
    'Citation findings are unavailable for this saved version.',
  )
  await openReview('Writing feedback')
  fireEvent.click(
    await screen.findByRole('button', { name: 'Retry writing feedback' }),
  )
  await screen.findByText('No eligible writing text was found.')
})

function renderReader(text: string, matches: ReaderMatch[], retry = false) {
  renderReportEvidence(text, [{ ...savedSource, matches }], retry)
}

test('preserves original UTF-16 text and focuses each overlapping saved match', async () => {
  const text = '📚 Cafe\u0301 & <img src=x>\r\nlast line'
  const start = text.indexOf('Cafe')
  const overlap = text.indexOf('&')
  const end = text.indexOf('\r')
  renderReader(text, [
    { type: 'near-exact', submitted: [overlap, text.length] },
    { type: 'exact', submitted: [start, end] },
    { type: 'exact', submitted: [1, start] }, // Splits the emoji.
  ])

  const reader = await screen.findByLabelText('Extracted submission text')
  expect(reader.textContent).toBe(text)
  expect(reader.querySelector('img')).toBeNull()
  expect(
    reader.querySelector('mark[data-match="exact near-exact"]')?.textContent,
  ).toBe(text.slice(overlap, end))
  expect(
    screen.getByText('Some saved ranges could not be located in this text.'),
  ).toBeTruthy()
  const previous = screen.getByRole<HTMLButtonElement>('button', {
    name: 'Previous match',
  })
  const next = screen.getByRole<HTMLButtonElement>('button', {
    name: 'Next match',
  })
  expect(previous.disabled).toBe(true)

  fireEvent.click(next)
  expect(screen.getByText('Match 1 of 2 · Exact')).toBeTruthy()
  expect(document.activeElement?.textContent).toBe(text.slice(start, end))
  expect(reader.textContent).toBe(text)
  fireEvent.click(next)
  expect(screen.getByText('Match 2 of 2 · Near-exact')).toBeTruthy()
  expect(document.activeElement?.textContent).toBe(text.slice(overlap))
  expect(next.disabled).toBe(true)
  fireEvent.click(previous)
  expect(document.activeElement?.textContent).toBe(text.slice(start, end))
})

test('jumps to a later text part and preserves a match across a UTF-16 part boundary', async () => {
  const prefix = 'a'.repeat(19_999)
  const match = '📚 spanning text'
  const text = `${prefix}${match}${'b'.repeat(20_000)}`
  renderReader(text, [
    { type: 'exact', submitted: [prefix.length, text.length] },
  ])
  const reader = await screen.findByLabelText('Extracted submission text')
  expect(reader.textContent).toBe(prefix)
  fireEvent.click(screen.getByRole('button', { name: 'Next match' }))
  expect(screen.getByText('Part 2 of 3')).toBeTruthy()
  expect(document.activeElement?.textContent).toBe(text.slice(19_999, 40_000))
  fireEvent.click(screen.getByRole('button', { name: 'Next text' }))
  expect(reader.textContent).toBe(text.slice(40_000))
  expect(reader.querySelector('mark')?.textContent).toBe(text.slice(40_000))
})

test('retries an unavailable reader and renders text without matches', async () => {
  renderReader('An unmatched submission.', [], true)
  await screen.findByText('The document reader could not be loaded.')
  expect(screen.getByText('40%')).toBeTruthy()
  fireEvent.click(screen.getByRole('button', { name: 'Retry reader' }))
  await screen.findByText('No matches under the current filters.')
  expect(screen.getByLabelText('Extracted submission text').textContent).toBe(
    'An unmatched submission.',
  )
  expect(
    screen.queryByRole('navigation', { name: 'Match navigation' }),
  ).toBeNull()
})

test('source selection scopes highlights and match navigation updates source details', async () => {
  const first = 'Library sentence'
  const last = 'Field notes sentence'
  const text = `📚 ${first}. ${last}.`
  const range = (value: string): [number, number] => [
    text.indexOf(value),
    text.indexOf(value) + value.length,
  ]
  renderReportEvidence(text, [
    {
      ...savedSource,
      matches: [{ type: 'near-exact', submitted: range(last) }],
    },
    {
      ...savedSource,
      sourceId: referenceVersionId,
      provenance: {
        title: 'Library draft',
        origin: 'DOCUMENT_VERSION',
        license: null,
      },
      reference: { versionNumber: 2 },
      coverage: { exact: 'complete', nearExact: 'complete' },
      matches: [{ type: 'exact', submitted: range(first) }],
    },
    {
      ...savedSource,
      sourceId: '93b02260-ec08-4a84-addc-49681f096d8f',
      provenance: null,
      coverage: { exact: 'unavailable', nearExact: 'input-limit' },
      matchedWords: null,
    },
  ])

  await screen.findByLabelText('Extracted submission text')
  const visibleMarks = () =>
    [
      ...screen
        .getByLabelText('Extracted submission text')
        .querySelectorAll('mark'),
    ].map((mark) => mark.textContent)
  const options = screen.getByRole('group', { name: 'Source highlights' })
  const all = within(options).getByRole<HTMLInputElement>('radio', {
    name: 'All sources',
  })
  const imported = within(options).getByRole<HTMLInputElement>('radio', {
    name: /Field notes/,
  })
  const missing = within(options).getByRole('radio', { name: /Source 3/ })
  const next = screen.getByRole<HTMLButtonElement>('button', {
    name: 'Next match',
  })
  const details = () =>
    within(screen.getByRole('region', { name: 'Source details' }))

  fireEvent.click(next)
  expect(all.checked).toBe(true)
  expect(details().getByRole('heading', { name: 'Library draft' })).toBeTruthy()
  expect(details().getByText('Library document')).toBeTruthy()
  expect(details().getByText('Version').nextElementSibling?.textContent).toBe(
    '2',
  )
  fireEvent.click(next)
  expect(details().getByText('Pasted reference text')).toBeTruthy()
  expect(details().getByText('CC BY 4.0')).toBeTruthy()
  expect(details().getByText('Truncated')).toBeTruthy()
  expect(
    details().getByText('Eligible words matched').nextElementSibling
      ?.textContent,
  ).toBe('3')

  imported.focus()
  fireEvent.click(imported)
  expect(document.activeElement).toBe(imported)
  expect(imported.checked).toBe(true)
  expect(visibleMarks()).toEqual([last])
  expect(
    screen.getByRole<HTMLButtonElement>('button', { name: 'Next match' })
      .disabled,
  ).toBe(true)
  fireEvent.click(missing)
  expect(details().getByText('Input limit')).toBeTruthy()
  expect(
    details().getByText('Provenance').nextElementSibling?.textContent,
  ).toBe('Unavailable')
  expect(
    details().getByText('Eligible words matched').nextElementSibling
      ?.textContent,
  ).toBe('Unavailable')
  expect(
    screen.getByText('No matches from this source under the current filters.'),
  ).toBeTruthy()
  expect(visibleMarks()).toEqual([])
  fireEvent.click(all)
  expect(visibleMarks()).toEqual([first, last])
  expect(screen.queryByRole('region', { name: 'Source details' })).toBeNull()
})

test('shows saved source coverage when submitted text is unavailable', async () => {
  renderReportEvidence('', [
    { ...savedSource, excluded: true, matchedWords: null },
  ])
  await screen.findByText('The extracted text for this version is unavailable.')
  fireEvent.click(screen.getByRole('radio', { name: /Field notes/ }))
  const details = within(screen.getByRole('region', { name: 'Source details' }))
  expect(details.getByText('Excluded by report filters')).toBeTruthy()
  expect(details.getByText('Truncated')).toBeTruthy()
})

test('applies filters to score and highlights together, then resets the saved view', async () => {
  const text = '📚 Alpha Beta Gamma'
  const submitted: [number, number] = [3, text.length]
  const sources: ReportSource[] = [
    { ...savedSource, matches: [{ type: 'near-exact', submitted }] },
    {
      ...savedSource,
      sourceId: referenceVersionId,
      provenance: {
        title: 'Library draft',
        origin: 'DOCUMENT_VERSION',
        license: null,
      },
      matches: [{ type: 'exact', submitted }],
    },
  ]
  const requests: AnalysisFilters[] = []
  renderReportEvidence(text, sources, false, undefined, (filters) => {
    requests.push(filters)
    if (requests.length === 1) return new Response(null, { status: 503 })
    const [near, exact] = viewSources(sources)
    return Response.json({
      jobId,
      documentId: submissionId,
      versionId,
      filters,
      score: {
        ...savedReport.score,
        totalWords: 3,
        eligibleWords: 2,
        exactWords: 0,
        nearExactWords: 2,
        matchedWords: 2,
        percentage: 100,
      },
      excludedRanges: [[9, 13]],
      sources: [
        { ...near, matchedWords: 2 },
        { ...exact, excluded: true, matchedWords: null, matches: [] },
      ],
    })
  })
  const visibleMarks = () => [
    ...screen
      .getByLabelText('Extracted submission text')
      .querySelectorAll('mark'),
  ]
  await screen.findByLabelText('Extracted submission text')
  const minimum = screen.getByRole<HTMLInputElement>('spinbutton', {
    name: 'Minimum match length (words)',
  })
  const type = screen.getByRole<HTMLInputElement>('checkbox', {
    name: 'Exact matches',
  })
  const exclude = within(
    screen.getByRole('group', { name: 'Exclude sources' }),
  ).getByRole<HTMLInputElement>('checkbox', { name: 'Library draft' })
  const apply = screen.getByRole('button', { name: 'Apply filters' })
  fireEvent.change(minimum, { target: { value: '4' } })
  fireEvent.click(apply)
  expect(
    await screen.findByText(
      'Enter a minimum match length from 5 to 50,000 words.',
    ),
  ).toBeTruthy()
  expect(requests).toHaveLength(0)
  fireEvent.change(minimum, { target: { value: '8' } })
  fireEvent.click(type)
  fireEvent.click(exclude)
  fireEvent.click(
    screen.getByRole('checkbox', { name: 'Exclude bibliography' }),
  )
  expect(screen.getByText('40%')).toBeTruthy()
  expect(visibleMarks()[0]?.getAttribute('data-match')).toBe('exact near-exact')
  fireEvent.click(apply)
  await screen.findByText(
    'The filters could not be applied. The current view is still displayed.',
  )
  expect(screen.getByText('40%')).toBeTruthy()
  fireEvent.click(apply)
  await screen.findByText('2 of 2 eligible words matched.')
  expect(requests[1]).toEqual({
    ...settings,
    matchTypes: ['near-exact'],
    excludedSourceIds: [referenceVersionId],
    minimumMatchWords: 8,
    excludeBibliography: true,
  })
  expect(
    visibleMarks().map((mark) => [
      mark.getAttribute('data-match'),
      mark.textContent?.trim(),
    ]),
  ).toEqual([
    ['near-exact', 'Alpha'],
    ['near-exact', 'Gamma'],
  ])
  expect(screen.getByLabelText('Extracted submission text').textContent).toBe(
    text,
  )
  fireEvent.click(screen.getByRole('button', { name: 'Next match' }))
  expect(document.activeElement?.textContent?.trim()).toBe('Alpha')
  fireEvent.click(
    screen.getByRole('button', { name: 'Reset to saved settings' }),
  )
  expect(screen.getByText('40%')).toBeTruthy()
  expect(visibleMarks()[0]?.textContent).toBe('Alpha Beta Gamma')
  expect(minimum.value).toBe('7')
  expect(type.checked).toBe(true)
  expect(exclude.checked).toBe(false)
  expect(requests).toHaveLength(2)
})

test('compares the selected occurrence using original text and saved alignment ranges', async () => {
  const submitted = 'Café spring tide'
  const sourceText = 'CAFE\u0301 winter tide'
  const range: [number, number] = [3, 3 + submitted.length]
  const fixture: ReportComparison = {
    jobId,
    sourceId,
    matchIndex: 0,
    type: 'near-exact',
    submitted: {
      text: submitted,
      range,
      truncated: false,
      citations: [{ text: '[4]', range: [20, 23], truncated: false }],
    },
    source: {
      text: sourceText,
      range: [0, sourceText.length],
      truncated: true,
      citations: null,
    },
    alignment: [
      { operation: 'equal', wordCount: 1, submitted: [3, 7], source: [0, 5] },
      {
        operation: 'substitution',
        wordCount: 1,
        submitted: [8, 14],
        source: [6, 12],
      },
      {
        operation: 'equal',
        wordCount: 1,
        submitted: [15, 19],
        source: [13, 17],
      },
    ],
  }
  let attempts = 0
  renderReportEvidence(
    `📚 ${submitted} [4]`,
    [
      {
        ...savedSource,
        matches: [
          { type: 'near-exact', submitted: range },
          { type: 'near-exact', submitted: range },
        ],
      },
    ],
    false,
    (index) => {
      if (index === 0 && attempts++ === 0)
        return new Response(null, { status: 503 })
      if (index === 0) return Response.json(fixture)
      return Response.json({
        ...fixture,
        matchIndex: index,
        source: { ...fixture.source, text: 'CAFE\u0301 summer tide' },
      })
    },
  )

  const next = await screen.findByRole('button', { name: 'Next match' })
  fireEvent.click(next)
  await screen.findByText('The selected match could not be loaded.')
  fireEvent.click(screen.getByRole('button', { name: 'Retry comparison' }))
  const source = await screen.findByLabelText('Source passage text')
  const submission = screen.getByLabelText('Submitted passage text')
  expect(source.textContent).toBe(sourceText)
  expect(submission.textContent).toBe(submitted)
  expect(submission.querySelector('mark')?.textContent).toBe('spring')
  expect(source.querySelector('mark')?.textContent).toBe('winter')
  expect(screen.getByText('[4]', { selector: 'li' })).toBeTruthy()
  expect(
    screen.getByText('Long passage. The text shown is an excerpt.'),
  ).toBeTruthy()
  expect(
    within(
      screen.getByRole('table', { name: 'Saved word alignment' }),
    ).getByRole('rowheader', { name: 'Replaced' }),
  ).toBeTruthy()
  expect(
    screen
      .getByRole('link', { name: 'Open private source record' })
      .getAttribute('href'),
  ).toBe(`/gateway/v1/sources/${sourceId}`)
  fireEvent.click(next)
  await screen.findByText('summer', { selector: 'mark' })
  expect(screen.getByLabelText('Source passage text').textContent).toBe(
    'CAFE\u0301 summer tide',
  )
})
