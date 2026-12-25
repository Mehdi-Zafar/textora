import { expect, test } from '@playwright/test'

test('desktop keyboard navigation reaches live API status from the collapsed sidebar', async ({
  page,
}) => {
  await page.goto('/')
  await expect(
    page.getByRole('heading', { name: 'Beyond the words.' }),
  ).toBeVisible()
  await page.keyboard.press('Tab')
  const skip = page.getByRole('link', { name: 'Skip to content' })
  await expect(skip).toBeFocused()
  await skip.press('Enter')
  await expect(page.getByRole('main')).toBeFocused()

  const sidebar = page.getByRole('complementary', { name: 'Workspace sidebar' })
  await expect(sidebar.getByRole('link', { name: 'Overview' })).toHaveAttribute(
    'aria-current',
    'page',
  )
  await page.getByRole('button', { name: 'Collapse sidebar' }).press('Enter')
  await expect(
    page.getByRole('button', { name: 'Expand sidebar' }),
  ).toHaveAttribute('aria-expanded', 'false')
  const statusLink = sidebar.getByRole('link', { name: 'Service status' })
  const readiness = page.waitForResponse(
    (response) => new URL(response.url()).pathname === '/api/health/ready',
  )
  await statusLink.press('Enter')

  expect((await readiness).ok()).toBe(true)
  await expect(page.getByRole('status')).toHaveText('Ready')
  await expect(statusLink).toHaveAttribute('aria-current', 'page')
  await expect(page.getByRole('main')).toBeFocused()
})

test('an explicit theme survives reload and System follows the browser preference', async ({
  page,
}) => {
  await page.emulateMedia({ colorScheme: 'light' })
  await page.goto('/')
  const html = page.locator('html')
  const theme = page.getByRole('combobox', { name: 'Color theme' })
  await expect(html).toHaveCSS('color-scheme', 'light')
  await theme.selectOption('dark')
  await expect(html).toHaveCSS('color-scheme', 'dark')
  await page.reload()
  await expect(theme).toHaveValue('dark')
  await expect(html).toHaveCSS('color-scheme', 'dark')

  await theme.selectOption('system')
  await expect(html).toHaveCSS('color-scheme', 'light')
  await page.emulateMedia({ colorScheme: 'dark' })
  await expect(html).toHaveCSS('color-scheme', 'dark')
})

test.describe('mobile shell', () => {
  test.use({ viewport: { width: 390, height: 844 }, colorScheme: 'dark' })

  test('drawer handles Escape and moves focus to content after route selection', async ({
    page,
  }) => {
    await page.goto('/')
    await expect(
      page.getByRole('complementary', { name: 'Workspace sidebar' }),
    ).toBeHidden()
    const trigger = page.getByRole('button', { name: 'Open navigation' })
    const dialog = page.getByRole('dialog', { name: 'Navigation' })

    await trigger.press('Enter')
    const close = dialog.getByRole('button', { name: 'Close navigation' })
    await expect(close).toBeFocused()
    await close.press('Tab')
    await expect(dialog.getByRole('link', { name: 'Overview' })).toBeFocused()
    await page.keyboard.press('Escape')
    await expect(dialog).toBeHidden()
    await expect(trigger).toBeFocused()
    await expect(trigger).toHaveAttribute('aria-expanded', 'false')

    await trigger.press('Enter')
    await dialog.getByRole('link', { name: 'Service status' }).press('Enter')
    await expect(dialog).toBeHidden()
    await expect(page.getByRole('main')).toBeFocused()
    await expect(page.getByRole('status')).toHaveText('Ready')
  })
})

test('the content policy blocks injected code and framing without breaking the app', async ({
  page,
}) => {
  const violations: string[] = []
  await page.exposeFunction('reportViolation', (directive: string) => {
    violations.push(directive)
  })
  await page.addInitScript(() => {
    document.addEventListener('securitypolicyviolation', (event) => {
      void (
        window as unknown as { reportViolation: (name: string) => void }
      ).reportViolation(event.effectiveDirective)
    })
  })
  const response = await page.goto('/')
  const headers = response!.headers()
  expect(headers['content-security-policy']).toContain("frame-ancestors 'none'")
  expect(headers['x-content-type-options']).toBe('nosniff')
  expect(headers['referrer-policy']).toBe('no-referrer')
  // The page keeps its own copy for web servers that send no policy.
  await expect(
    page.locator('meta[http-equiv="Content-Security-Policy"]'),
  ).toHaveAttribute('content', /script-src 'self'/)

  await expect(
    page.getByRole('heading', { name: 'Beyond the words.' }),
  ).toBeVisible()
  await page.getByRole('link', { name: 'Service status' }).first().click()
  await expect(page.getByRole('status')).toHaveText('Ready')
  expect(violations).toEqual([])

  await page.evaluate(() => {
    const script = document.createElement('script')
    script.textContent = 'document.documentElement.dataset.injected = "true"'
    document.body.append(script)
  })
  await expect.poll(() => violations).toContain('script-src-elem')
  await expect(page.locator('html')).not.toHaveAttribute('data-injected')
})
