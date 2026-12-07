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
