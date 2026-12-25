import { Buffer } from 'node:buffer'
import { execFileSync } from 'node:child_process'
import { createReadStream } from 'node:fs'
import { readFile } from 'node:fs/promises'
import process from 'node:process'
import { fileURLToPath, URL } from 'node:url'
import AxeBuilder from '@axe-core/playwright'
import {
  expect,
  test,
  type BrowserContext,
  type Download,
  type Page,
} from '@playwright/test'

test.describe.configure({ mode: 'serial' })

// The API allows 16 seconds for extraction, and the first one also starts the analyzer cold.
const extractionTimeout = 20_000

async function signIn(page: Page, email: string) {
  const password = 'textora test library password'
  await page.goto('/register')
  await page.getByLabel('Email address').fill(email)
  await page.getByLabel('Password').fill(password)
  await page.getByRole('button', { name: 'Create an account' }).click()
  await page.getByRole('link', { name: 'Continue to sign in' }).click()
  await page.getByLabel('Email address').fill(email)
  await page.getByLabel('Password').fill(password)
  await page.getByRole('button', { name: 'Sign in' }).click()
  await expect(page).toHaveURL('/account')
}

async function readReportPdf(pdf: Download) {
  expect(pdf.suggestedFilename()).toBe('textora-similarity-report.pdf')
  const extracted = execFileSync(
    'uv',
    [
      'run',
      '--locked',
      '--project',
      'services/analysis',
      'python',
      '-c',
      'import json, sys; from pypdf import PdfReader; print(json.dumps(chr(10).join(page.extract_text() for page in PdfReader(sys.argv[1]).pages)))',
      await pdf.path(),
    ],
    { encoding: 'utf8', timeout: 20_000 },
  )
  return (JSON.parse(extracted) as string)
    .normalize('NFC')
    .replace(/\s+/gu, ' ')
}

test('pastes, previews, renames, searches and deletes a private document', async ({
  page,
  browser,
  baseURL,
}) => {
  test.setTimeout(60_000)
  await page.goto('/documents')
  await expect(page).toHaveURL('/sign-in')
  await signIn(page, 'library-owner@example.test')
  await page.getByRole('link', { name: 'Documents', exact: true }).click()
  await expect(
    page.getByText('Your library is empty.', { exact: false }),
  ).toBeVisible()
  await page.getByRole('link', { name: 'Add document' }).click()
  await page.getByRole('radio', { name: 'Paste text' }).check()
  await page.getByRole('button', { name: 'Add document' }).click()
  await expect(page.getByRole('alert')).toHaveText(
    'Enter a title and some text.',
  )
  const original =
    'First paragraph with naïve text and 📚.\n\nSecond <em>literal</em> paragraph.'
  await page.getByLabel('Title', { exact: true }).fill('Research notes')
  await page.getByLabel('Document text').fill(original)
  await page.getByRole('button', { name: 'Add document' }).click()
  await expect(
    page.getByRole('heading', { name: 'Research notes' }),
  ).toBeVisible({ timeout: extractionTimeout })
  await expect(page.getByLabel('Extracted document text')).toHaveText(
    original,
    { useInnerText: true },
  )
  const privateUrl = page.url()

  const other = await browser.newContext({ baseURL })
  try {
    const visitor = await other.newPage()
    await signIn(visitor, 'library-other@example.test')
    await visitor.goto(privateUrl)
    await expect(visitor.getByRole('alert')).toHaveText(
      'This document is unavailable.',
    )
    await expect(
      visitor.getByText('First paragraph', { exact: false }),
    ).toHaveCount(0)
  } finally {
    await other.close()
  }

  await page.getByRole('button', { name: 'Rename', exact: true }).click()
  await page.getByLabel('Document title').fill('Revised research notes')
  await page.getByRole('button', { name: 'Save title' }).click()
  await expect(
    page.getByRole('heading', { name: 'Revised research notes' }),
  ).toBeVisible()
  await page.getByRole('link', { name: 'Back to library' }).click()
  await page.getByRole('searchbox').fill('REVISED')
  await page.getByRole('button', { name: 'Search', exact: true }).click()
  await page.getByRole('link', { name: /Revised research notes/ }).click()
  await page.getByRole('button', { name: 'Delete', exact: true }).click()
  const dialog = page.getByRole('dialog', { name: 'Delete this document?' })
  await expect(
    dialog.getByRole('button', { name: 'Keep document' }),
  ).toBeFocused()
  await dialog.getByRole('button', { name: 'Delete document' }).click()
  await expect(page.getByText('Document deleted.')).toBeVisible()
  await page.goto(privateUrl)
  await expect(page.getByRole('alert')).toHaveText(
    'This document is unavailable.',
  )
})

test('chooses and uploads a TXT file on a narrow viewport', async ({
  page,
}) => {
  test.setTimeout(60_000)
  await page.setViewportSize({ width: 320, height: 780 })
  await signIn(page, 'library-mobile@example.test')
  await page.getByRole('button', { name: 'Open navigation' }).click()
  await page
    .getByRole('dialog', { name: 'Navigation' })
    .getByRole('link', { name: 'Documents' })
    .click()
  await page.getByRole('link', { name: 'Add document' }).click()
  const picker = page.getByLabel('Choose a file')
  await picker.setInputFiles({
    name: 'choice.csv',
    mimeType: 'text/csv',
    buffer: Buffer.from('invalid'),
  })
  await expect(page.getByRole('alert')).toHaveText(
    'Choose a PDF, DOCX, or TXT file.',
  )
  await picker.setInputFiles({
    name: 'field-notes.txt',
    mimeType: 'text/plain',
    buffer: Buffer.from('A file selected from the mobile picker.'),
  })
  await expect(page.getByText('Selected field-notes.txt')).toBeVisible()
  await page.getByRole('button', { name: 'Add document' }).click()
  await expect(
    page.getByRole('heading', { name: 'field-notes.txt' }),
  ).toBeVisible({ timeout: extractionTimeout })
  await expect(page.getByLabel('Extracted document text')).toHaveText(
    'A file selected from the mobile picker.',
  )
  expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBe(
    320,
  )
  await page.reload()
  await expect(page.getByLabel('Extracted document text')).toHaveText(
    'A file selected from the mobile picker.',
  )
  const download = page.waitForEvent('download')
  await page.getByRole('link', { name: 'Download original' }).click()
  expect((await download).suggestedFilename()).toBe('document')
})

test('rejects a mislabeled PDF and previews genuine PDF pages and DOCX paragraphs', async ({
  page,
}) => {
  test.setTimeout(60_000)
  await signIn(page, 'library-formats@example.test')
  const fixture = (name: string) =>
    fileURLToPath(new URL(`../fixtures/documents/${name}`, import.meta.url))
  await page.goto('/documents/new')
  const files = page.getByLabel('Choose a file')
  const submit = page.getByRole('button', { name: 'Add document' })
  await files.setInputFiles({
    name: 'fake.pdf',
    mimeType: 'application/pdf',
    buffer: Buffer.from('Plain text fixture'),
  })
  await submit.click()
  await expect(page.getByRole('alert')).toContainText(
    'Textora could not read this format.',
  )
  await files.setInputFiles(fixture('page-notes.pdf'))
  await submit.click()
  await expect(page.getByLabel('Extracted document text')).toHaveText(
    'Textora first test page.',
    { timeout: extractionTimeout },
  )
  await page.getByLabel('PDF page').selectOption('2')
  await expect(page.getByLabel('Extracted document text')).toHaveText(
    'Textora second test page.',
  )
  await page.goto('/documents/new')
  await files.setInputFiles(fixture('reading-notes.docx'))
  await submit.click()
  await expect(page.getByLabel('Extracted document text')).toHaveText(
    'Textora DOCX test paragraph.',
    { timeout: extractionTimeout },
  )
})

test('imports and retrieves an explicitly selected comparison source', async ({
  page,
  baseURL,
}) => {
  test.setTimeout(60_000)
  await signIn(page, 'source-import@example.test')
  const sources = '/api/v1/sources'
  const headers = { Origin: baseURL ?? '' }
  const fixture = fileURLToPath(
    new URL('../fixtures/documents/reading-notes.docx', import.meta.url),
  )
  const imported = await page.request.post(sources, {
    headers,
    multipart: { file: createReadStream(fixture), license: 'CC0' },
  })
  expect(imported.status()).toBe(201)
  const { sourceId } = (await imported.json()) as { sourceId: string }
  const list = await page.request.get(sources)
  expect(await list.json()).toMatchObject({
    sources: [{ id: sourceId, provenance: [{ license: 'CC0' }] }],
  })
  const matches = await page.request.get(`${sources}/${sourceId}/passages`, {
    params: { q: 'DOCX paragraph' },
  })
  expect(await matches.json()).toEqual({
    passages: [
      {
        ordinal: 0,
        startUtf16: 0,
        endUtf16: 'Textora DOCX test paragraph.'.length,
      },
    ],
    nextCursor: null,
  })
})

test('creates a mixed-source analysis and opens its saved report on mobile', async ({
  page,
  baseURL,
  request,
}) => {
  test.setTimeout(120_000)
  const origin = new URL(baseURL!).origin
  await useWorkflowSession(page.context(), origin, 'mixed-owner')
  const headers = { Origin: origin }
  const submittedPassage = 'Café files contain five words in order'
  const sourcePassage = 'CAFE\u0301 files contain five words in order'
  const submittedText = `📚 [4] Start. ${submittedPassage}. End.`
  const sourceText = `Source [9]. ${sourcePassage}. Again. ${sourcePassage}.`
  const document = await page.request.post('/api/v1/documents', {
    headers,
    data: { title: 'Submission', text: submittedText },
  })
  expect(document.status()).toBe(201)
  const {
    document: { id, version },
  } = (await document.json()) as {
    document: { id: string; version: { id: string } }
  }
  const source = await page.request.post('/api/v1/sources', {
    headers,
    data: { title: 'Reference', text: sourceText },
  })
  expect(source.status()).toBe(201)
  const { sourceId } = (await source.json()) as { sourceId: string }
  const endpoint = `/api/v1/documents/${id}/versions/${version.id}/exact-matches`
  const data = { sourceId }
  expect((await request.post(endpoint, { headers, data })).status()).toBe(401)
  expect((await page.request.post(endpoint, { data })).status()).toBe(403)
  const exact = await page.request.post(endpoint, { headers, data })
  expect(exact.status()).toBe(200)
  expect(exact.headers()['cache-control']).toBe('no-store')
  const result = (await exact.json()) as {
    documentId: string
    versionId: string
    sourceId: string
    outputTruncated: boolean
    matches: {
      submitted: [number, number]
      source: [number, number]
      wordCount: number
      sourceEvidence: { text: string; truncated: boolean }
    }[]
  }
  expect(result).toMatchObject({
    documentId: id,
    versionId: version.id,
    sourceId,
    profile: 'exact-alignment-v2',
    minimumWordsPerMatch: 5,
    outputTruncated: false,
  })
  expect(result.matches.map((match) => match.source[0])).toEqual([
    sourceText.indexOf(sourcePassage),
    sourceText.lastIndexOf(sourcePassage),
  ])
  for (const match of result.matches) {
    expect(match.wordCount).toBe(7)
    expect(submittedText.slice(...match.submitted)).toBe(submittedPassage)
    expect(sourceText.slice(...match.source)).toBe(sourcePassage)
    expect(match.sourceEvidence).toEqual({
      text: sourcePassage,
      truncated: false,
    })
  }

  const nearPassage = 'CAFE\u0301 research files hold five words in order'
  const nearText = `📘 Archive. ${nearPassage}. Later.`
  const nearSource = await page.request.post('/api/v1/sources', {
    headers,
    data: { title: 'Edited reference', text: nearText },
  })
  expect(nearSource.status()).toBe(201)
  const { sourceId: nearSourceId } = (await nearSource.json()) as {
    sourceId: string
  }
  const nearSelection = { sourceId: nearSourceId }
  const nearEndpoint = endpoint.replace('/exact-matches', '/near-exact-matches')
  expect(
    (
      await request.post(nearEndpoint, { headers, data: nearSelection })
    ).status(),
  ).toBe(401)
  expect(
    (await page.request.post(nearEndpoint, { data: nearSelection })).status(),
  ).toBe(403)
  const near = await page.request.post(nearEndpoint, {
    headers,
    data: nearSelection,
  })
  expect(near.status()).toBe(200)
  expect(near.headers()['cache-control']).toBe('no-store')
  const nearResult = (await near.json()) as {
    matches: {
      submitted: [number, number]
      source: [number, number]
    }[]
  }
  expect(nearResult).toMatchObject({
    documentId: id,
    versionId: version.id,
    sourceId: nearSelection.sourceId,
    profile: 'near-exact-alignment-v1',
    candidateSearchTruncated: false,
    outputTruncated: false,
    matches: [
      {
        submittedWordCount: 7,
        sourceWordCount: 8,
        matchingWordCount: 6,
        editDistance: 2,
        alignment: [
          { operation: 'equal', wordCount: 1 },
          { operation: 'deletion', wordCount: 1 },
          { operation: 'equal', wordCount: 1 },
          { operation: 'substitution', wordCount: 1 },
          { operation: 'equal', wordCount: 4 },
        ],
        submittedEvidence: { text: submittedPassage, truncated: false },
        sourceEvidence: { text: nearPassage, truncated: false },
      },
    ],
  })
  const [nearMatch] = nearResult.matches
  expect(submittedText.slice(...nearMatch!.submitted)).toBe(submittedPassage)
  expect(nearText.slice(...nearMatch!.source)).toBe(nearPassage)

  const unrelated = await page.request.post('/api/v1/sources', {
    headers,
    data: {
      title: 'Unrelated',
      text: 'Marine currents shape distant coastlines.',
    },
  })
  expect(unrelated.status()).toBe(201)
  const unrelatedSelection = (await unrelated.json()) as { sourceId: string }
  const noMatch = await page.request.post(endpoint, {
    headers,
    data: { sourceId: unrelatedSelection.sourceId },
  })
  expect(noMatch.status()).toBe(200)
  expect(await noMatch.json()).toMatchObject({
    matches: [],
    outputTruncated: false,
  })
  const noNearMatch = await page.request.post(nearEndpoint, {
    headers,
    data: { sourceId: unrelatedSelection.sourceId },
  })
  expect(noNearMatch.status()).toBe(200)
  expect(await noNearMatch.json()).toMatchObject({
    matches: [],
    candidateSearchTruncated: false,
    outputTruncated: false,
  })

  const libraryReference = await page.request.post('/api/v1/documents', {
    headers,
    data: { title: 'Library reference', text: sourceText },
  })
  expect(libraryReference.status()).toBe(201)
  const { document: reference } = (await libraryReference.json()) as {
    document: { id: string; version: { id: string } }
  }
  await page.setViewportSize({ width: 320, height: 800 })
  await page.goto(`/documents/${id}`)
  await page.getByRole('link', { name: 'Analyze document' }).click()
  await expect(
    page.getByRole('heading', { name: 'New analysis' }),
  ).toBeVisible()
  await page.getByRole('checkbox', { name: /Library reference/ }).check()
  await page.getByRole('radio', { name: 'Private sources' }).check()
  await page.getByRole('checkbox', { name: 'Edited reference' }).check()
  await page.getByLabel('Exclude quotations').check()
  await page.getByRole('button', { name: 'Queue analysis' }).click()
  await expect(page).toHaveURL(/\/analysis\/[a-f0-9-]{36}$/u)
  await expect(
    page.getByRole('heading', { name: 'Analysis progress' }),
  ).toBeVisible()
  const progressPath = new URL(page.url()).pathname
  const jobId = progressPath.split('/').at(-1)!
  const jobPath = `/api/v1/analysis-jobs/${jobId}`
  const reportLink = page.getByRole('link', { name: 'Open report' })
  await expect(reportLink).toBeVisible({ timeout: 30_000 })
  await expect(page.getByText('2 of 2 references processed')).toBeVisible()
  await reportLink.click()
  await expect(
    page.getByRole('heading', { name: 'Similarity report' }),
  ).toBeVisible()
  await expect(page.getByText('7 of 10 eligible words matched.')).toBeVisible()
  await expect(
    page.getByRole('checkbox', { name: 'Exclude quotations' }),
  ).toBeChecked()
  const reader = page.getByLabel('Extracted submission text')
  await expect(reader).toHaveJSProperty('textContent', submittedText)
  const nextMatch = page.getByRole('button', { name: 'Next match' })
  const selectedMatch = reader.locator('mark[tabindex="-1"]')
  const sourceDetails = page.getByRole('region', { name: 'Source details' })
  await nextMatch.focus()
  await nextMatch.press('Enter')
  await expect(selectedMatch).toBeFocused()
  await expect(selectedMatch).toHaveText(submittedPassage)
  await expect(selectedMatch).toHaveAttribute('data-match', 'near-exact')
  await expect(
    sourceDetails.getByRole('heading', { name: 'Edited reference' }),
  ).toBeVisible()
  await expect(sourceDetails.getByText('Pasted reference text')).toBeVisible()
  const submittedComparison = page.getByLabel('Submitted passage text')
  const sourceComparison = page.getByLabel('Source passage text')
  await expect(submittedComparison).toHaveJSProperty(
    'textContent',
    submittedPassage,
  )
  await expect(sourceComparison).toHaveJSProperty('textContent', nearPassage)
  await expect(
    submittedComparison.locator('mark[data-operation="substitution"]'),
  ).toHaveText('contain')
  await expect(
    sourceComparison.locator('mark[data-operation="deletion"]'),
  ).toHaveText('research')
  await expect(
    page
      .getByRole('region', { name: 'Submitted passage', exact: true })
      .getByText('[4]', { exact: true }),
  ).toBeVisible()
  await expect(
    page.getByRole('table', { name: 'Saved word alignment' }),
  ).toBeVisible()
  await nextMatch.focus()
  await nextMatch.press('Enter')
  await expect(selectedMatch).toBeFocused()
  await expect(selectedMatch).toHaveAttribute('data-match', 'exact')
  await expect(
    sourceDetails.getByRole('heading', { name: 'Library reference' }),
  ).toBeVisible()
  await expect(sourceDetails.getByText('Library document')).toBeVisible()
  await expect(sourceComparison).toHaveJSProperty('textContent', sourcePassage)
  await expect(
    page
      .getByRole('region', { name: 'Source passage', exact: true })
      .getByText('[9]', { exact: true }),
  ).toBeVisible()
  await expect(
    page.getByRole('link', { name: 'Open reference document' }),
  ).toHaveAttribute('href', `/documents/${reference.id}`)
  await page.getByRole('button', { name: 'Previous match' }).click()
  await expect(selectedMatch).toHaveAttribute('data-match', 'near-exact')
  const sourceOptions = page.getByRole('group', { name: 'Source highlights' })
  await sourceOptions.getByRole('radio', { name: /Library reference/ }).check()
  await expect(selectedMatch).toHaveAttribute('data-match', 'exact')
  await expect(reader.locator('mark[data-match~="near-exact"]')).toHaveCount(0)
  await expect(
    sourceDetails.getByText('Complete', { exact: true }),
  ).toHaveCount(2)
  await expect(page.getByText('7 of 10 eligible words matched.')).toBeVisible()
  await sourceOptions.getByRole('radio', { name: 'All sources' }).check()
  await expect(reader.locator('mark[data-match~="near-exact"]')).toHaveCount(1)
  expect(
    await page.evaluate(() => globalThis.document.documentElement.scrollWidth),
  ).toBe(320)
  const exclusions = page.getByRole('group', { name: 'Exclude sources' })
  const excludeReference = exclusions.getByRole('checkbox', {
    name: 'Library reference',
  })
  await excludeReference.check()
  await expect(reader.locator('mark[data-match~="exact"]')).toHaveCount(1)
  const apply = page.getByRole('button', { name: 'Apply filters' })
  await apply.click()
  await expect(page.getByText('Viewing applied filters.')).toBeVisible()
  await expect(reader.locator('mark[data-match~="exact"]')).toHaveCount(0)
  await expect(reader.locator('mark[data-match~="near-exact"]')).toHaveCount(1)
  await expect(
    page
      .locator('dt')
      .filter({ hasText: /^Near-exact words$/u })
      .locator('xpath=following-sibling::dd'),
  ).toHaveText('7')
  await page
    .getByRole('spinbutton', { name: 'Minimum match length (words)' })
    .fill('9')
  const pdfDownload = page.waitForEvent('download')
  await page.getByRole('button', { name: 'Download PDF' }).click()
  const pdfText = await readReportPdf(await pdfDownload)
  expect(pdfText).toContain('7 of 10 eligible words matched')
  expect(pdfText).toContain('Minimum match length 5 words')
  expect(pdfText).toContain('Selected 2 · Compared 2 · Fully compared 2')
  expect(pdfText).toContain('Sources excluded 1')
  expect(pdfText).toContain('Library reference')
  expect(pdfText).toContain('Excluded by report filters')
  expect(pdfText).toContain(submittedPassage)
  expect(pdfText).toContain(nearPassage.normalize('NFC'))
  expect(pdfText).not.toContain(sourcePassage.normalize('NFC'))
  await apply.click()
  await expect(page.getByText('0 of 10 eligible words matched.')).toBeVisible()
  await expect(reader.locator('mark')).toHaveCount(0)
  await page.getByRole('button', { name: 'Reset to saved settings' }).click()
  await expect(excludeReference).not.toBeChecked()
  await expect(page.getByText('7 of 10 eligible words matched.')).toBeVisible()
  await expect(
    reader.locator('mark[data-match="exact near-exact"]'),
  ).toHaveCount(1)
  await page.reload()
  await expect(page.getByText('7 of 10 eligible words matched.')).toBeVisible()
  await expect(reader).toHaveJSProperty('textContent', submittedText)
  await page.goto('/analysis')
  await expect(page.getByRole('link', { name: /Submission/ })).toHaveAttribute(
    'href',
    progressPath,
  )
  const saved = await page.request.get(`${jobPath}/report`)
  expect(saved.status()).toBe(200)
  expect(saved.headers()['cache-control']).toBe('no-store')
  const report = await saved.json()
  const projectedSources = await page.request.get(`${jobPath}/report/sources`)
  expect(projectedSources.status()).toBe(200)
  expect(await projectedSources.json()).toMatchObject({
    sources: [
      { sourceId: nearSelection.sourceId, matchedWords: 7 },
      { sourceId: reference.version.id, matchedWords: 7 },
    ],
  })
  expect(report).toMatchObject({
    jobId,
    documentId: id,
    versionId: version.id,
    initialScore: {
      status: 'available',
      eligibleWords: 10,
      exactWords: 7,
      nearExactWords: 0,
    },
    sources: [
      {
        sourceId: nearSelection.sourceId,
        nearExact: { matches: nearResult.matches },
      },
      {
        sourceId: reference.version.id,
        reference: {
          documentId: reference.id,
          versionId: reference.version.id,
          versionNumber: 1,
        },
        coverage: { exact: 'complete', nearExact: 'complete' },
      },
    ],
  })
  const filtered = await page.request.post(`${jobPath}/report/score`, {
    headers,
    data: { excludedSourceIds: [reference.version.id] },
  })
  expect(filtered.status()).toBe(200)
  expect(await filtered.json()).toMatchObject({
    score: {
      status: 'available',
      comparableSources: 1,
      exactWords: 0,
      nearExactWords: 7,
    },
  })
  expect(await (await page.request.get(`${jobPath}/report`)).json()).toEqual(
    report,
  )

  const other = await page.context().browser()!.newContext({ baseURL })
  try {
    await useWorkflowSession(other, origin, 'mixed-visitor')
    const visitor = await other.newPage()
    const visitorSource = await visitor.request.post('/api/v1/sources', {
      headers,
      data: { title: 'Other reference', text: sourceText },
    })
    expect(visitorSource.status()).toBe(201)
    const foreign = (await visitorSource.json()) as { sourceId: string }
    expect((await visitor.request.get(`${jobPath}/report`)).status()).toBe(404)
    expect(
      (await visitor.request.get(`${jobPath}/report/matches`)).status(),
    ).toBe(404)
    expect(
      (await visitor.request.get(`${jobPath}/report/sources`)).status(),
    ).toBe(404)
    expect(
      (
        await visitor.request.post(`${jobPath}/report/export/pdf`, {
          headers,
          data: {},
        })
      ).status(),
    ).toBe(404)
    expect(
      (
        await visitor.request.get(
          `${jobPath}/report/sources/${nearSourceId}/matches/0`,
        )
      ).status(),
    ).toBe(404)
    expect(
      (await visitor.request.get(`${jobPath}/report/overview`)).status(),
    ).toBe(404)
    expect((await visitor.request.get(jobPath)).status()).toBe(404)
    expect(
      (await visitor.request.post(endpoint, { headers, data })).status(),
    ).toBe(404)
    expect(
      (
        await visitor.request.post(nearEndpoint, {
          headers,
          data: nearSelection,
        })
      ).status(),
    ).toBe(404)
    expect(
      (
        await page.request.post(endpoint, {
          headers,
          data: { sourceId: foreign.sourceId },
        })
      ).status(),
    ).toBe(404)
    expect(
      (
        await page.request.post(nearEndpoint, {
          headers,
          data: { sourceId: foreign.sourceId },
        })
      ).status(),
    ).toBe(404)
  } finally {
    await other.close()
  }
})

async function fillPastedDocument(page: Page, title: string, text: string) {
  await page.getByRole('radio', { name: 'Paste text' }).check()
  await page.getByLabel('Title', { exact: true }).fill(title)
  await page.getByLabel('Document text').fill(text)
}

async function checkAccessibility(page: Page, stage: string) {
  const { violations } = await new AxeBuilder({ page })
    .withTags(['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa'])
    .analyze()
  expect(
    violations.map(({ id, nodes }) => ({
      id,
      nodes: nodes.map(({ target, failureSummary }) => ({
        target,
        failureSummary,
      })),
    })),
    stage,
  ).toEqual([])
}

const coreScenarios = [
  { name: 'desktop', width: 1440, theme: 'dark', file: true },
  { name: 'mobile', width: 320, theme: 'light', file: false },
] as const

async function useWorkflowSession(
  context: BrowserContext,
  origin: string,
  account: 'desktop' | 'mobile' | 'visitor' | 'mixed-owner' | 'mixed-visitor',
) {
  const sessions = JSON.parse(
    process.env.TEXTORA_E2E_WORKFLOW_SESSIONS ?? '{}',
  ) as Partial<Record<typeof account, string>>
  const value = sessions[account]
  if (!value) throw new Error('The workflow requires a seeded test session.')
  await context.addCookies([
    {
      name: 'textora_session',
      value,
      url: origin,
      httpOnly: true,
      sameSite: 'Lax',
    },
  ])
}

test('organizes batch uploads, monitors their jobs and opens a separate analysis from history', async ({
  page,
  browser,
  baseURL,
}) => {
  test.setTimeout(150_000)
  page.setDefaultTimeout(15_000)
  await page.setViewportSize({ width: 320, height: 900 })
  const origin = new URL(baseURL!).origin
  await useWorkflowSession(page.context(), origin, 'mobile')
  const text =
    'The reading group records several observations about seasonal bird migration.'
  const secondTitle = 'Workspace study B.txt'
  const firstTitle = 'Workspace study A.txt'
  await page.goto('/documents/new')
  await page.getByText('Upload multiple files', { exact: true }).click()
  const file = (name: string, body: string) => ({
    name,
    mimeType: 'text/plain',
    buffer: Buffer.from(body),
  })
  await page
    .getByLabel('Choose files', { exact: true })
    .setInputFiles([
      file(firstTitle, `${text} The first draft adds background.`),
      file('unsupported.csv', text),
      file(secondTitle, `${text} The second draft adds an example.`),
    ])
  await page.getByRole('button', { name: 'Upload files' }).click()
  await expect(
    page.getByText('2 of 3 files saved.', { exact: true }),
  ).toBeVisible({ timeout: 45_000 })
  await expect(page.getByText('Unsupported file format.')).toBeVisible()
  const outcomes = page.getByRole('list', { name: 'Upload files and outcomes' })
  const documentPath = await outcomes
    .getByRole('listitem')
    .filter({ hasText: firstTitle })
    .getByRole('link', { name: 'Open saved document' })
    .getAttribute('href')
  expect(documentPath).toMatch(/^\/documents\//u)

  await page.goto('/documents')
  await page.getByText('Folders, tags, and sorting', { exact: true }).click()
  await page
    .getByLabel('Label name', { exact: true })
    .fill('Workspace coursework')
  await page.getByRole('button', { name: 'Create label' }).click()
  await expect(
    page.getByRole('button', { name: 'Rename Workspace coursework' }),
  ).toBeVisible()
  await page.getByLabel('Label type').selectOption('tag')
  await page
    .getByLabel('Label name', { exact: true })
    .fill('Workspace reviewed')
  await page.getByRole('button', { name: 'Create label' }).click()
  await expect(
    page.getByRole('button', { name: 'Rename Workspace reviewed' }),
  ).toBeVisible()

  await page.goto(documentPath!)
  await page.getByText('Organize document', { exact: true }).click()
  await page
    .getByLabel('Document folder')
    .selectOption({ label: 'Workspace coursework' })
  await page.getByRole('checkbox', { name: 'Workspace reviewed' }).check()
  await page.getByRole('button', { name: 'Save organization' }).click()
  await expect(page.getByText('Document organization saved.')).toBeVisible()
  await page.goto('/documents')
  await page.getByText('Folders, tags, and sorting', { exact: true }).click()
  await page
    .getByRole('combobox', { name: /^Tag\b/u })
    .selectOption({ label: 'Workspace reviewed' })
  await page.getByLabel('Sort by').selectOption('title')
  await expect(
    page.getByRole('list', { name: 'Documents' }).getByRole('link'),
  ).toHaveCount(1)
  await expect(
    page.getByRole('link', { name: /Workspace study A/ }),
  ).toBeVisible()

  const source = await page.request.post('/api/v1/sources', {
    headers: { Origin: origin },
    data: { title: 'Workspace migration notes', text },
  })
  expect(source.status()).toBe(201)
  await page.goto('/analysis/batch')
  await page.getByRole('checkbox', { name: /Workspace study A/ }).check()
  await page.getByRole('checkbox', { name: /Workspace study B/ }).check()
  await page
    .getByRole('checkbox', { name: 'Workspace migration notes' })
    .check()
  await page.getByRole('button', { name: 'Queue batch' }).click()
  await expect(
    page.getByRole('heading', { name: 'Batch progress' }),
  ).toBeVisible()
  const batchPath = new URL(page.url()).pathname
  const batchItems = page.getByRole('list', { name: 'Batch outcomes' })
  await expect(batchItems.getByText('complete', { exact: true })).toHaveCount(
    2,
    { timeout: 45_000 },
  )
  await checkAccessibility(page, 'batch analysis at 320 px')
  await batchItems.getByRole('link', { name: firstTitle }).click()
  await expect(page).toHaveURL(/\/analysis\/[a-f0-9-]{36}$/u)
  const prior = new URL(page.url()).pathname
  await expect(page.getByRole('link', { name: 'Open report' })).toBeVisible()
  await page
    .getByRole('link', { name: 'Review settings and run again' })
    .click()
  const length = page.getByLabel('Minimum match length (words)')
  await expect(length).toHaveValue('5')
  await length.fill('7')
  await page.getByRole('button', { name: 'Queue analysis' }).click()
  await expect(
    page.getByRole('heading', { name: 'Analysis progress' }),
  ).toBeVisible()
  const reanalysis = new URL(page.url()).pathname
  expect(reanalysis).not.toBe(prior)
  await expect(page.getByRole('link', { name: 'Open report' })).toBeVisible({
    timeout: 45_000,
  })
  const newReport = await page.request.get(
    `/api/v1${reanalysis.replace('/analysis/', '/analysis-jobs/')}/report/overview`,
  )
  expect(newReport.status()).toBe(200)
  expect((await newReport.json()).settings.minimumMatchWords).toBe(7)
  await page.getByRole('link', { name: 'History for this document' }).click()
  await expect(
    page
      .getByRole('list', { name: 'Analysis history' })
      .getByRole('link', { name: /Workspace study A/ }),
  ).toHaveCount(2)
  const oldReport = await page.request.get(
    `/api/v1${prior.replace('/analysis/', '/analysis-jobs/')}/report/overview`,
  )
  expect(oldReport.status()).toBe(200)
  expect((await oldReport.json()).settings.minimumMatchWords).toBe(5)

  const visitor = await browser.newContext()
  try {
    await useWorkflowSession(visitor, origin, 'visitor')
    expect(
      (
        await visitor.request.get(
          `${origin}/api/v1${batchPath.replace('/analysis/', '/analysis-jobs/')}`,
        )
      ).status(),
    ).toBe(404)
    expect(
      (
        await visitor.request.get(
          `${origin}/api/v1${prior.replace('/analysis/', '/analysis-jobs/')}/configuration`,
        )
      ).status(),
    ).toBe(404)
  } finally {
    await visitor.close()
  }
})

for (const { name, width, theme, file } of coreScenarios) {
  test(`D09 core workflow gate on ${name} in ${theme} mode`, async ({
    page,
    browser,
    request,
    baseURL,
  }) => {
    test.setTimeout(120_000)
    await page.setViewportSize({ width, height: 900 })
    await page.emulateMedia({ colorScheme: theme })
    const origin = new URL(baseURL!).origin
    const outsideOrigins = new Set<string>()
    await page.route(/^https?:\/\//u, async (route) => {
      const target = new URL(route.request().url()).origin
      if (target === origin) await route.continue()
      else {
        outsideOrigins.add(target)
        await route.abort()
      }
    })

    const referenceTitle = 'Pier observations'
    const source =
      'The Café field team measures winter tides beside the wooden pier each morning'
    const passage =
      'The cafe\u0301 field team measures spring tides beside the wooden pier each morning'
    const text = `📚 Field notes.\n${passage}.\nDistinct closing material.`
    await useWorkflowSession(page.context(), origin, name)
    await page.goto('/documents/new')
    await fillPastedDocument(page, referenceTitle, `${source}.`)
    await page.getByRole('button', { name: 'Add document' }).press('Enter')
    await expect(
      page.getByRole('heading', { name: referenceTitle }),
    ).toBeVisible({ timeout: 20_000 })
    const referencePath = new URL(page.url()).pathname

    await page.goto('/documents/new')
    const title = file ? 'pier-submission.txt' : 'Pier submission'
    if (file) {
      await page.getByLabel('Choose a file').setInputFiles({
        name: title,
        mimeType: 'text/plain',
        buffer: Buffer.from(text),
      })
      await expect(page.getByRole('status')).toContainText(title)
    } else {
      await fillPastedDocument(page, title, text)
    }
    await checkAccessibility(page, `${name} upload form`)
    await page.getByRole('button', { name: 'Add document' }).press('Enter')
    await expect(page.getByRole('heading', { name: title })).toBeVisible({
      timeout: 20_000,
    })
    await expect(page.getByLabel('Extracted document text')).toHaveJSProperty(
      'textContent',
      text,
    )
    const documentPath = new URL(page.url()).pathname
    await page.getByRole('link', { name: 'Analyze document' }).press('Enter')
    await page.getByRole('checkbox', { name: /Pier observations/u }).check()
    await checkAccessibility(page, `${name} analysis form`)
    await page.getByRole('button', { name: 'Queue analysis' }).press('Enter')
    await expect(page).toHaveURL(/\/analysis\/[a-f0-9-]{36}$/u)
    const jobId = new URL(page.url()).pathname.split('/').at(-1)
    const jobPath = `/api/v1/analysis-jobs/${jobId}`
    const openReport = page.getByRole('link', { name: 'Open report' })
    await expect(openReport).toBeVisible({ timeout: 30_000 })
    await expect(page.getByText('1 of 1 references processed')).toBeVisible()
    await openReport.press('Enter')
    await expect(
      page.getByText('13 of 18 eligible words matched.'),
    ).toBeVisible()
    const reportUrl = page.url()

    const reader = page.getByLabel('Extracted submission text')
    await expect(reader).toHaveJSProperty('textContent', text)
    const nextMatch = page.getByRole('button', { name: 'Next match' })
    const active = reader.locator('mark[tabindex="-1"]')
    await nextMatch.press('Enter')
    await expect(active).toBeFocused()
    await expect(active).toHaveAttribute('data-match', 'exact')
    await nextMatch.press('Enter')
    await expect(active).toBeFocused()
    await expect(active).toHaveText(passage)
    const comparisonHeading = page.getByRole('heading', {
      name: 'Match comparison',
    })
    await page.getByRole('link', { name: 'Compare passages' }).press('Enter')
    await expect(comparisonHeading).toBeFocused()
    const submitted = page.getByRole('region', {
      name: 'Submitted passage',
      exact: true,
    })
    const reference = page.getByRole('region', {
      name: 'Source passage',
      exact: true,
    })
    await expect(
      submitted.getByLabel('Submitted passage text'),
    ).toHaveJSProperty('textContent', passage)
    await expect(reference.getByLabel('Source passage text')).toHaveJSProperty(
      'textContent',
      source,
    )
    await expect(
      submitted.locator('mark[data-operation="substitution"]'),
    ).toHaveText('spring')
    await expect(
      reference.locator('mark[data-operation="substitution"]'),
    ).toHaveText('winter')
    await expect(
      reference.getByRole('link', { name: 'Open reference document' }),
    ).toHaveAttribute('href', referencePath)
    const left = (await submitted.boundingBox())!
    const right = (await reference.boundingBox())!
    if (file) {
      expect(left.y).toBe(right.y)
      expect(left.x + left.width).toBeLessThan(right.x)
    } else {
      expect(left.x).toBe(right.x)
      expect(left.y + left.height).toBeLessThan(right.y)
    }
    expect(
      await page.evaluate(() => document.documentElement.scrollWidth),
    ).toBe(width)
    await checkAccessibility(page, `${name} report and match comparison`)

    await page.getByRole('checkbox', { name: 'Near-exact matches' }).uncheck()
    await page.getByRole('button', { name: 'Apply filters' }).press('Enter')
    await expect(
      page.getByText('12 of 18 eligible words matched.'),
    ).toBeVisible()
    await expect(reader.locator('mark[data-match~="near-exact"]')).toHaveCount(
      0,
    )
    const download = page.waitForEvent('download')
    const exportPath = `${jobPath}/report/export/pdf`
    const pdfResponse = page.waitForResponse(
      (response) => response.url() === `${origin}${exportPath}`,
      { timeout: 20_000 },
    )
    await page.getByRole('button', { name: 'Download PDF' }).press('Enter')
    const pdfText = await readReportPdf(await download)
    const response = await pdfResponse
    expect(response.status()).toBe(200)
    expect(response.headers()['cache-control']).toBe('no-store')
    expect(pdfText).toContain('12 of 18 eligible words matched')
    expect(pdfText).toContain('Match types Exact')
    expect(pdfText).toContain('2 eligible matches')
    expect(pdfText).toContain('tides beside the wooden pier each morning')
    expect(pdfText).not.toContain('spring tides')

    const headers = { Origin: origin }
    if (file) {
      expect((await request.get(`${jobPath}/report/view`)).status()).toBe(401)
      const other = await browser.newContext({ baseURL })
      try {
        await useWorkflowSession(other, origin, 'visitor')
        const visitor = await other.newPage()
        await visitor.goto(reportUrl)
        await expect(visitor.getByRole('alert')).toHaveText(
          'This report is unavailable.',
        )
        expect(
          (await visitor.request.get(`/api/v1${documentPath}`)).status(),
        ).toBe(404)
        expect(
          (
            await visitor.request.post(exportPath, { headers, data: {} })
          ).status(),
        ).toBe(404)
      } finally {
        await other.close()
      }
    }

    await page.goto(documentPath)
    await page
      .getByRole('button', { name: 'Delete', exact: true })
      .press('Enter')
    const confirm = page.getByRole('dialog', { name: 'Delete this document?' })
    await expect(
      confirm.getByRole('button', { name: 'Keep document' }),
    ).toBeFocused()
    await confirm
      .getByRole('button', { name: 'Delete document' })
      .press('Enter')
    await expect(page.getByText('Document deleted.')).toBeVisible()
    expect((await page.request.get(`${jobPath}/report/view`)).status()).toBe(
      404,
    )
    expect(
      (await page.request.post(exportPath, { headers, data: {} })).status(),
    ).toBe(404)
    expect((await page.request.get(`/api/v1${referencePath}`)).status()).toBe(
      200,
    )
    expect([...outsideOrigins]).toEqual([])
  })
}

test('reviews citation evidence and local writing suggestions on mobile', async ({
  page,
  browser,
  baseURL,
}) => {
  test.setTimeout(120_000)
  await page.setViewportSize({ width: 320, height: 900 })
  const origin = new URL(baseURL!).origin
  await useWorkflowSession(page.context(), origin, 'desktop')
  const headers = { Origin: origin }
  const source =
    'The field team measures the tides beside the wooden pier each morning.'
  const reference =
    '[1] M. Reed, “Pier observations,” Field Notes, 2026. doi:10.1234/pier.'
  const text = `📚 Cafe\u0301 notes. ${source} [1] [2] The the team could of written a diferent report.\n\nReferences\n${reference}`
  const upload = await page.request.post('/api/v1/documents', {
    headers,
    data: { title: 'Citation and writing review', text },
  })
  expect(upload.status()).toBe(201)
  const { document } = (await upload.json()) as {
    document: { id: string; version: { id: string } }
  }
  const imported = await page.request.post('/api/v1/sources', {
    headers,
    data: { title: 'Local pier source', text: source },
  })
  expect(imported.status()).toBe(201)
  const { sourceId } = (await imported.json()) as { sourceId: string }
  const queued = await page.request.post('/api/v1/analysis-jobs', {
    headers,
    data: {
      documentId: document.id,
      versionId: document.version.id,
      sourceIds: [sourceId],
    },
  })
  expect(queued.status()).toBe(202)
  const { jobId } = (await queued.json()) as { jobId: string }
  await page.goto(`/analysis/${jobId}`)
  const report = page.getByRole('link', { name: 'Open report' })
  await expect(report).toBeVisible({ timeout: 30_000 })
  await report.press('Enter')
  const reader = page.getByLabel('Extracted submission text')
  await expect(reader).toHaveJSProperty('textContent', text)
  await page
    .locator('summary')
    .filter({ hasText: /^Citation review$/u })
    .press('Enter')
  await expect(page.getByText('1 missing', { exact: false })).toBeVisible()
  const active = reader.locator('mark[data-passage][tabindex="-1"]')
  await page.getByRole('button', { name: 'Locate citation 2' }).press('Enter')
  await expect(active).toBeFocused()
  await expect(active).toHaveText('[2]')
  await page.getByRole('button', { name: 'Locate reference 1' }).press('Enter')
  await expect(active).toHaveText(reference)
  await page
    .getByRole('button', { name: 'Verification for reference 1' })
    .press('Enter')
  await expect(
    page.getByText('Crossref verification is disabled.', { exact: false }),
  ).toBeVisible()
  await page
    .locator('summary')
    .filter({ hasText: /^Writing feedback$/u })
    .press('Enter')
  await expect(
    page.getByText('Flesch Reading Ease', { exact: true }),
  ).toBeVisible()
  await page
    .getByRole('button', { name: 'Locate spelling suggestion 1' })
    .press('Enter')
  await expect(active).toBeFocused()
  await expect(active).toHaveText('diferent')
  await page
    .getByRole('button', { name: 'Locate grammar suggestion 1' })
    .press('Enter')
  await expect(active).toBeFocused()
  await expect(active).toHaveText('The the')
  await page
    .locator('summary')
    .filter({ hasText: /^AI writing assessment$/u })
    .press('Enter')
  await expect(
    page.getByText(
      'AI writing assessment is unavailable pending independent evaluation.',
    ),
  ).toBeVisible()
  await expect(
    page.getByRole('button', { name: /Locate assessment passage/ }),
  ).toHaveCount(0)
  await checkAccessibility(page, 'citation and writing review')
  await page.getByRole('button', { name: 'Open navigation' }).click()
  await page.getByRole('link', { name: 'Dashboard', exact: true }).click()
  await expect(
    page.getByRole('heading', { name: 'Dashboard', level: 1 }),
  ).toBeVisible()
  const saved = page.getByRole('list', { name: 'Saved report summaries' })
  const savedReport = saved.getByRole('link', {
    name: /Citation and writing review/,
  })
  await expect(savedReport).toHaveAttribute('href', `/analysis/${jobId}/report`)
  await expect(savedReport).toContainText('1 of 1 sources compared')
  await expect(
    page
      .getByRole('list', { name: 'Workspace activity' })
      .getByRole('link', { name: /Citation and writing review Report saved/ }),
  ).toBeVisible()
  expect(
    await page.evaluate(() => globalThis.document.documentElement.scrollWidth),
  ).toBe(320)
  await checkAccessibility(page, 'dashboard')
  const visitor = await browser.newContext()
  try {
    await useWorkflowSession(visitor, origin, 'visitor')
    const dashboard = await visitor.request.get(`${origin}/api/v1/dashboard`)
    expect(dashboard.status()).toBe(200)
    const response = await dashboard.text()
    expect(response).not.toContain(document.id)
    expect(response).not.toContain(jobId)
    expect(response).not.toContain('Citation and writing review')
    for (const suffix of ['citation-links', 'writing', 'ai-assessment'])
      expect(
        (
          await visitor.request.get(
            `${origin}/api/v1/analysis-jobs/${jobId}/report/${suffix}`,
          )
        ).status(),
      ).toBe(404)
  } finally {
    await visitor.close()
  }
})

test('uploads a new version and compares the exact files and saved reports on mobile', async ({
  page,
  browser,
  baseURL,
}) => {
  test.setTimeout(150_000)
  await page.setViewportSize({ width: 320, height: 900 })
  const origin = new URL(baseURL!).origin
  await useWorkflowSession(page.context(), origin, 'mobile')
  const headers = { Origin: origin }
  const shared =
    'The research team measured winter tides near the pier each morning.'
  const before = `${shared}\nThe original draft records blue notices.`
  const after = `${shared}\nThe revised draft records yellow notices.`
  const initial = await page.request.post('/api/v1/documents', {
    headers,
    data: { title: 'Versioned tidal record', text: before },
  })
  expect(initial.status()).toBe(201)
  const { document } = (await initial.json()) as {
    document: { id: string; version: { id: string } }
  }
  const path = `/documents/${document.id}`

  const imported = await page.request.post('/api/v1/sources', {
    headers,
    data: { title: 'Version comparison reference', text: shared },
  })
  expect(imported.status()).toBe(201)
  const { sourceId } = (await imported.json()) as { sourceId: string }
  async function analyze(versionId: string, minimumMatchWords: number) {
    const queued = await page.request.post('/api/v1/analysis-jobs', {
      headers,
      data: {
        documentId: document.id,
        versionId,
        sourceIds: [sourceId],
        filters: { minimumMatchWords },
      },
    })
    expect(queued.status()).toBe(202)
    const { jobId } = (await queued.json()) as { jobId: string }
    await page.goto(`/analysis/${jobId}`)
    await expect(page.getByRole('link', { name: 'Open report' })).toBeVisible({
      timeout: 45_000,
    })
    return jobId
  }

  const originalJob = await analyze(document.version.id, 5)
  await page.goto(path)
  await page
    .locator('summary')
    .filter({ hasText: /^Versions$/u })
    .click()
  await page.getByLabel('File for new version').setInputFiles({
    name: 'revised-tides.txt',
    mimeType: 'text/plain',
    buffer: Buffer.from(after),
  })
  await page.getByRole('button', { name: 'Upload new version' }).click()
  await expect(page.getByText('Version 2 added.', { exact: true })).toBeVisible(
    { timeout: 20_000 },
  )
  const latestPath = new URL(page.url()).pathname
  const latestId = latestPath.split('/').at(-1)!
  expect(latestId).not.toBe(document.version.id)
  await expect(page.getByLabel('Extracted document text')).toHaveJSProperty(
    'textContent',
    after,
  )
  const revisedJob = await analyze(latestId, 7)
  await page.goto(latestPath)
  await page
    .locator('summary')
    .filter({ hasText: /^Versions$/u })
    .click()
  await page.getByRole('button', { name: 'Compare versions' }).click()
  const changes = page.getByRole('list', { name: 'Text changes in order' })
  await expect(
    changes.getByText('The original draft records blue notices.'),
  ).toBeVisible()
  await expect(
    changes.getByText('The revised draft records yellow notices.'),
  ).toBeVisible()
  const original = page.getByRole('region', { name: 'Results for version 1' })
  const revised = page.getByRole('region', { name: 'Results for version 2' })
  await expect(original.getByText('5 words', { exact: true })).toBeVisible()
  await expect(revised.getByText('7 words', { exact: true })).toBeVisible()
  await expect(
    original.getByRole('link', { name: 'Open report for version 1' }),
  ).toHaveAttribute('href', `/analysis/${originalJob}/report`)
  await expect(
    revised.getByRole('link', { name: 'Open report for version 2' }),
  ).toHaveAttribute('href', `/analysis/${revisedJob}/report`)
  expect(
    await page.evaluate(() => globalThis.document.documentElement.scrollWidth),
  ).toBe(320)
  await checkAccessibility(page, 'version comparison')

  await original
    .getByRole('link', { name: 'Analysis history for version 1' })
    .click()
  await expect(
    page.getByRole('list', { name: 'Analysis history' }).getByRole('link'),
  ).toHaveCount(1)
  await page.getByRole('link', { name: 'New analysis' }).click()
  await expect(
    page.getByRole('heading', { name: 'New analysis' }),
  ).toBeVisible()
  await expect(page).toHaveURL(
    `/analysis/new?documentId=${document.id}&versionId=${document.version.id}`,
  )
  await expect(
    page.getByRole('paragraph').filter({ hasText: /^Version 1$/u }),
  ).toBeVisible()
  await page.goto(`${path}/versions/${document.version.id}`)
  await expect(page.getByLabel('Extracted document text')).toHaveJSProperty(
    'textContent',
    before,
  )
  const persisted = await page.request.get(
    `/api/v1${path}/versions/${document.version.id}/content`,
  )
  expect(await persisted.text()).toBe(before)

  const visitor = await browser.newContext()
  try {
    await page.goto(`/analysis/${revisedJob}/report`)
    await page.getByLabel('Export format').selectOption('json')
    const download = page.waitForEvent('download')
    await page.getByRole('button', { name: 'Download JSON' }).click()
    const exported = await download
    expect(exported.suggestedFilename()).toBe('textora-similarity-report.json')
    const snapshot = JSON.parse(
      await readFile(await exported.path(), 'utf8'),
    ) as {
      filters: { minimumMatchWords: number }
      versionNumber: number
    }
    expect(snapshot.versionNumber).toBe(2)
    expect(snapshot.filters.minimumMatchWords).toBe(7)

    await page.getByText('Share report summary', { exact: true }).click()
    await page.getByLabel('Link expires after').selectOption('1')
    await page.getByRole('button', { name: 'Create private link' }).click()
    const link = page.getByRole('textbox', { name: 'Private link' })
    await expect(link).toBeVisible()
    const target = await link.inputValue()
    const recipient = await visitor.newPage()
    await recipient.setViewportSize({ width: 320, height: 900 })
    await recipient.goto(target)
    await expect(
      recipient.getByRole('heading', { name: 'Verified similarity' }),
    ).toBeVisible()
    await expect(
      recipient.getByText('Minimum match length 7 words'),
    ).toBeVisible()
    await expect(recipient.getByText('Versioned tidal record')).toHaveCount(0)
    await expect(recipient.getByText(shared, { exact: true })).toHaveCount(0)
    await checkAccessibility(recipient, 'shared report')
    await page.getByRole('button', { name: 'Revoke link' }).click()
    await expect(page.getByText('Link revoked.')).toBeVisible()
    await recipient.reload()
    await expect(
      recipient.getByText('This report link is unavailable.'),
    ).toBeVisible()

    await useWorkflowSession(visitor, origin, 'visitor')
    const query = new URLSearchParams({
      before: document.version.id,
      after: latestId,
    })
    for (const endpoint of [
      `${path}/versions`,
      `${path}/versions/${latestId}`,
      `${path}/versions/compare?${query}`,
      `/analysis-jobs?documentId=${document.id}&versionId=${document.version.id}`,
      `/analysis-jobs/${originalJob}/report/overview`,
    ]) {
      expect(
        (await visitor.request.get(`${origin}/api/v1${endpoint}`)).status(),
      ).toBe(404)
    }
  } finally {
    await visitor.close()
  }
})
