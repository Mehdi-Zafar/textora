import { Buffer } from 'node:buffer'
import { fileURLToPath, URL } from 'node:url'
import { expect, test, type Page } from '@playwright/test'

test.describe.configure({ mode: 'serial' })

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

test('pastes, previews, renames, searches and deletes a private document', async ({
  page,
  browser,
  baseURL,
}) => {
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
  ).toBeVisible()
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
  ).toBeVisible()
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
  )
})
