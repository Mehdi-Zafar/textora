import { Buffer } from 'node:buffer'
import { readFile } from 'node:fs/promises'
import process from 'node:process'
import AxeBuilder from '@axe-core/playwright'
import { expect, test, type Page } from '@playwright/test'

const password = 'textora browser test password'

async function enterCredentials(page: Page, email: string, value = password) {
  await page.getByLabel('Email address').fill(email)
  await page.getByLabel('Password').fill(value)
}

test('registers, signs in, restores the session on reload and signs out', async ({
  page,
  context,
}) => {
  const email = 'desktop-reader@example.test'
  await page.goto('/account')
  await expect(page).toHaveURL('/sign-in')
  await expect(page.getByText('Sign in to view your account.')).toBeVisible()
  const sidebar = page.getByRole('complementary', { name: 'Workspace sidebar' })
  await sidebar.getByRole('link', { name: 'Create an account' }).click()
  await expect(page).toHaveTitle('Create an account | Textora')
  await enterCredentials(page, email)
  await page.getByRole('button', { name: 'Create an account' }).click()
  await expect(page.getByRole('status')).toHaveText(
    'Registration request received. You can now try signing in.',
  )
  expect(await context.cookies()).toHaveLength(0)

  await page.getByRole('link', { name: 'Continue to sign in' }).click()
  await enterCredentials(page, email, 'incorrect password')
  await page.getByRole('button', { name: 'Sign in' }).click()
  await expect(page.getByRole('alert')).toHaveText(
    'The email address or password is incorrect.',
  )
  await page.getByLabel('Password').fill(password)
  await page.getByLabel('Password').press('Enter')
  await expect(page).toHaveURL('/account')
  await expect(page.getByRole('main')).toBeFocused()
  await expect(page.getByText(email)).toBeVisible()
  await expect(sidebar.getByRole('link', { name: 'Account' })).toHaveAttribute(
    'aria-current',
    'page',
  )
  await expect(sidebar.getByRole('link', { name: 'Sign in' })).toHaveCount(0)
  expect(await context.cookies()).toEqual([
    expect.objectContaining({
      name: 'textora_session',
      httpOnly: true,
      sameSite: 'Lax',
    }),
  ])

  await page.reload()
  await expect(page.getByText(email)).toBeVisible()
  await page.getByRole('button', { name: 'Sign out' }).click()
  await expect(page).toHaveURL('/sign-in')
  await expect(
    page.getByRole('status').filter({ hasText: 'You signed out.' }),
  ).toBeVisible()
  expect(await context.cookies()).toHaveLength(0)
  await page.goto('/account')
  await expect(page).toHaveURL('/sign-in')
  await page.goto('/dashboard')
  await expect(page).toHaveURL('/sign-in')
  await expect(page.getByText('Sign in to open your dashboard.')).toBeVisible()
  await enterCredentials(page, email)
  await page.getByRole('button', { name: 'Sign in' }).click()
  await expect(page).toHaveURL('/dashboard')
  await expect(
    sidebar.getByRole('link', { name: 'Dashboard' }),
  ).toHaveAttribute('aria-current', 'page')
  await expect(
    page.getByText('Add a document to start your workspace activity.'),
  ).toBeVisible()
})

test.describe('mobile authentication', () => {
  test.use({ viewport: { width: 320, height: 740 }, colorScheme: 'dark' })

  test('validates by keyboard and returns to sign-in after server revocation', async ({
    page,
    context,
    request,
    baseURL,
  }) => {
    const email = 'mobile-reader@example.test'
    await page.goto('/')
    const trigger = page.getByRole('button', { name: 'Open navigation' })
    await trigger.press('Enter')
    const drawer = page.getByRole('dialog', { name: 'Navigation' })
    await drawer.getByRole('link', { name: 'Create an account' }).press('Enter')
    await expect(drawer).toBeHidden()
    await expect(page.getByRole('main')).toBeFocused()

    const submit = page.getByRole('button', { name: 'Create an account' })
    await submit.press('Enter')
    const emailInput = page.getByLabel('Email address')
    await expect(emailInput).toBeFocused()
    await expect(emailInput).toHaveAccessibleDescription(
      'Enter a valid email address.',
    )
    expect(
      await page.evaluate(() => document.documentElement.scrollWidth),
    ).toBe(320)
    await enterCredentials(page, email)
    await submit.click()
    await page.getByRole('link', { name: 'Continue to sign in' }).click()
    await enterCredentials(page, email)
    await page.getByRole('button', { name: 'Sign in' }).click()
    await expect(page.getByText(email)).toBeVisible()

    await trigger.press('Enter')
    await expect(drawer.getByRole('link', { name: 'Account' })).toBeVisible()
    await expect(drawer.getByRole('link', { name: 'Sign in' })).toHaveCount(0)
    await page.keyboard.press('Escape')

    const cookies = await context.cookies()
    const revoked = await request.post('/api/v1/auth/logout-all', {
      headers: {
        Origin: baseURL ?? '',
        Cookie: cookies.map(({ name, value }) => `${name}=${value}`).join('; '),
      },
    })
    expect(revoked.status()).toBe(204)
    // The separate request revokes the server session while the browser retains its cookie.
    await page.reload()
    await expect(page).toHaveURL('/sign-in')
    await expect(page.getByText('Sign in to view your account.')).toBeVisible()
    await expect(page.getByText(email)).toHaveCount(0)
    await trigger.press('Enter')
    await expect(drawer.getByRole('link', { name: 'Sign in' })).toBeVisible()
    await expect(
      drawer.getByRole('link', { name: 'Account', exact: true }),
    ).toHaveCount(0)
  })
})

test('explains reached account limits on mobile', async ({
  page,
  context,
  baseURL,
}) => {
  const sessions = JSON.parse(
    process.env.TEXTORA_E2E_WORKFLOW_SESSIONS ?? '{}',
  ) as Record<string, string>
  await context.addCookies([
    {
      name: 'textora_session',
      value: sessions.visitor!,
      url: baseURL!,
      httpOnly: true,
      sameSite: 'Lax',
    },
  ])
  const checkPage = async () => {
    expect(
      await page.evaluate(() => document.documentElement.scrollWidth),
    ).toBe(320)
    const { violations } = await new AxeBuilder({ page })
      .withTags(['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa'])
      .analyze()
    expect(violations).toEqual([])
  }
  // The infrastructure suite proves enforcement. These responses stand in for a full account.
  await page.route('**/api/v1/auth/account/usage', (route) =>
    route.fulfill({
      json: {
        storageBytes: { used: 1024 ** 3, limit: 1024 ** 3 },
        documents: { used: 412, limit: 1000 },
        sources: { used: 8, limit: 500 },
        activeAnalyses: { used: 1, limit: 10 },
        analysisRetentionDays: 90,
      },
    }),
  )
  await page.route('**/api/v1/documents', (route) =>
    route.request().method() === 'POST'
      ? route.fulfill({
          status: 409,
          json: {
            error: {
              code: 'STORAGE_LIMIT_REACHED',
              message:
                'This upload would exceed the storage available to the account.',
            },
          },
        })
      : route.continue(),
  )
  await page.setViewportSize({ width: 320, height: 800 })
  await page.goto('/account')
  const usage = page.getByRole('region', { name: 'Usage and limits' })
  await expect(usage.getByText('1.0 GiB of 1.0 GiB')).toBeVisible()
  await expect(usage.getByText('Limit reached')).toHaveCount(1)
  await expect(usage.getByText('deleted after 90 days')).toBeVisible()
  await checkPage()

  await page.goto('/documents/new')
  await page
    .locator('input[type="file"]')
    .first()
    .setInputFiles({
      name: 'notes.txt',
      mimeType: 'text/plain',
      buffer: Buffer.from('Reading notes for the seminar.'),
    })
  await page.getByRole('button', { name: 'Add document' }).press('Enter')
  await expect(page.getByRole('alert')).toHaveText(
    'Your account has reached its storage or document limit. Delete documents you no longer need, then try again.',
  )
  await checkPage()
})

test('recovers an account using a saved code and exports and deletes personal data', async ({
  page,
  context,
}) => {
  await page.setViewportSize({ width: 320, height: 800 })
  const email = 'self-service@example.test'
  const replacement = 'my replacement Textora password'
  await page.goto('/register')
  await enterCredentials(page, email)
  await page.getByRole('button', { name: 'Create an account' }).click()
  await page.getByRole('link', { name: 'Continue to sign in' }).click()
  await enterCredentials(page, email)
  await page.getByRole('button', { name: 'Sign in' }).click()
  await expect(page).toHaveURL('/account')
  await page.getByLabel('Display name').fill('Field researcher')
  await page
    .getByLabel('Show analysis outcomes in my private notifications')
    .check()
  await page.getByRole('button', { name: 'Save settings' }).click()
  await expect(page.getByText('Settings saved.')).toBeVisible()
  await expect(page.getByText('No analysis outcomes yet.')).toBeVisible()
  const usage = page.getByRole('region', { name: 'Usage and limits' })
  await expect(usage.getByText('0 of 1,000')).toBeVisible()
  await expect(usage.getByText('0 B of 1.0 GiB')).toBeVisible()
  await expect(
    usage.getByText(
      'Finished analyses are kept until you delete their documents.',
    ),
  ).toBeVisible()
  await expect(usage.getByText('Limit reached')).toHaveCount(0)
  await page.getByText('Generate recovery code', { exact: true }).click()
  await page.locator('#recovery-password').fill(password)
  await page.getByRole('button', { name: 'Generate code' }).click()
  const recovery = page.getByLabel('Recovery code', { exact: true })
  await expect(recovery).toBeVisible()
  const code = await recovery.inputValue()
  expect(code).toMatch(/^[A-Za-z0-9_-]{43}$/u)
  const accessibility = await new AxeBuilder({ page })
    .withTags(['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa'])
    .analyze()
  expect(accessibility.violations).toEqual([])

  await page.getByRole('button', { name: 'Sign out' }).click()
  await page.getByRole('link', { name: 'Forgot your password?' }).click()
  await page.getByLabel('Email address').fill(email)
  await page.getByLabel('Recovery code', { exact: true }).fill(code)
  await page.getByLabel('New password').fill(replacement)
  await page.getByRole('button', { name: 'Reset password' }).click()
  await page
    .getByRole('link', { name: 'Sign in with your new password' })
    .click()
  await enterCredentials(page, email, replacement)
  await page.getByRole('button', { name: 'Sign in' }).click()
  await expect(page.getByLabel('Display name')).toHaveValue('Field researcher')

  const downloading = page.waitForEvent('download')
  await page.getByRole('link', { name: 'Download my data' }).click()
  const archive = await downloading
  expect(archive.suggestedFilename()).toBe('textora-account-export.json')
  const content = JSON.parse(await readFile(await archive.path(), 'utf8')) as {
    format: string
    records: { kind: string; data: { displayName?: string } }[]
  }
  expect(content.format).toBe('textora-account-export-v1')
  expect(content.records[0]).toMatchObject({
    kind: 'account',
    data: { displayName: 'Field researcher' },
  })
  await page.getByText('Delete account', { exact: true }).click()
  await page.locator('#delete-password').fill(replacement)
  await page.getByLabel('Type DELETE to confirm').fill('DELETE')
  await page.getByRole('button', { name: 'Permanently delete account' }).click()
  await expect(page).toHaveURL('/sign-in')
  await expect(
    page.getByText('Your account and its data were deleted.'),
  ).toBeVisible()
  expect(await context.cookies()).toHaveLength(0)
})
