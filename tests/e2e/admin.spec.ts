import process from 'node:process'
import AxeBuilder from '@axe-core/playwright'
import { expect, test } from '@playwright/test'

test('shows administration health only to administrators on mobile', async ({
  page,
  context,
  baseURL,
  request,
}) => {
  const sessions = JSON.parse(
    process.env.TEXTORA_E2E_WORKFLOW_SESSIONS ?? '{}',
  ) as Record<string, string>
  const cookie = (account: string) => ({
    name: 'textora_session',
    value: sessions[account]!,
    url: baseURL!,
    httpOnly: true,
    sameSite: 'Lax' as const,
  })
  await page.setViewportSize({ width: 320, height: 850 })
  expect((await request.get('/api/v1/admin/health')).status()).toBe(401)
  await context.addCookies([cookie('visitor')])
  await page.goto('/admin')
  await expect(
    page.getByText('Administrator access is required.'),
  ).toBeVisible()
  expect((await page.request.get('/api/v1/admin/health')).status()).toBe(403)

  await context.addCookies([cookie('administrator')])
  await page.reload()
  await expect(
    page.getByRole('heading', { name: 'Administration health' }),
  ).toBeVisible()
  await expect(
    page.getByRole('region', { name: 'Analysis worker' }).getByText('Online'),
  ).toBeVisible({ timeout: 20_000 })
  await expect(
    page
      .getByRole('region', { name: 'Services' })
      .getByText('Redis from worker'),
  ).toBeVisible()
  await expect(
    page
      .getByRole('region', { name: 'Analysis backlog' })
      .getByText('Ready to dispatch'),
  ).toBeVisible()
  await expect(
    page
      .getByRole('region', { name: 'Discovery providers' })
      .getByText('Crossref'),
  ).toBeVisible()
  await expect(
    page
      .getByRole('region', { name: 'Administrator access audit' })
      .getByText('Administrator access granted'),
  ).toBeVisible()
  // The worker runs cleanup when it starts.
  const storage = page.getByRole('region', { name: 'Storage and cleanup' })
  await expect(async () => {
    await page.getByRole('button', { name: 'Refresh health' }).click()
    await expect(storage.getByText('Complete', { exact: true })).toBeVisible({
      timeout: 2_000,
    })
  }).toPass({ timeout: 20_000 })
  await expect(storage.getByText('Files without a record')).toBeVisible()
  const refresh = page.waitForResponse('**/api/v1/admin/health')
  await page.getByRole('button', { name: 'Refresh health' }).press('Enter')
  expect((await refresh).status()).toBe(200)

  await page.getByRole('button', { name: 'Open navigation' }).press('Enter')
  const menu = page.getByRole('dialog', { name: 'Navigation' })
  await expect(
    menu.getByRole('link', { name: 'Administration' }),
  ).toHaveAttribute('aria-current', 'page')
  await page.keyboard.press('Escape')
  expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBe(
    320,
  )
  const accessibility = await new AxeBuilder({ page })
    .withTags(['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa'])
    .analyze()
  expect(accessibility.violations).toEqual([])
})
