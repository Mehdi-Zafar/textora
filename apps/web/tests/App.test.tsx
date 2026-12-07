import { act, fireEvent, screen, within } from '@testing-library/react'
import { expect, test, vi } from 'vitest'
import { renderApp } from './renderApp'

const ready = { status: 'ready' }

function renderShell(path = '/', readiness = vi.fn<typeof fetch>()) {
  return renderApp(path, (url, options) =>
    String(url).endsWith('/v1/auth/me')
      ? Promise.resolve(new Response(null, { status: 401 }))
      : readiness(url, options),
  )
}

test('renders the welcome route and navigates to live service status', async () => {
  const fetcher = vi.fn<typeof fetch>().mockResolvedValue(Response.json(ready))
  renderShell('/', fetcher)
  expect(screen.getByRole('heading', { level: 1 }).textContent).toBe(
    'Beyond the words.',
  )
  expect(fetcher).not.toHaveBeenCalled()

  fireEvent.click(screen.getByRole('link', { name: 'Check service status' }))

  expect(
    screen.getByRole('heading', { level: 1, name: 'Service status' }),
  ).toBeTruthy()
  expect(
    await within(screen.getByRole('status')).findByText('Ready'),
  ).toBeTruthy()
  expect(fetcher).toHaveBeenCalledWith(
    '/gateway/health/ready',
    expect.anything(),
  )
  expect(document.title).toBe('Service status | Textora')
})

test('provides a route back to the welcome page from a missing page', () => {
  renderShell('/missing')
  expect(screen.getByRole('heading', { name: 'Page not found' })).toBeTruthy()
  fireEvent.click(screen.getByRole('link', { name: 'Back to Textora' }))
  expect(
    screen.getByRole('heading', { name: 'Beyond the words.' }),
  ).toBeTruthy()
})

test('announces an in-progress request and disables duplicate checks', () => {
  const fetcher = vi.fn<typeof fetch>(() => new Promise(() => {}))
  renderShell('/status', fetcher)
  expect(screen.getByRole('status').textContent).toBe('Checking connection')
  expect(
    screen.getByRole<HTMLButtonElement>('button', { name: 'Recheck' }).disabled,
  ).toBe(true)
})

test('shows failure and recovers when the user rechecks', async () => {
  const fetcher = vi
    .fn<typeof fetch>()
    .mockRejectedValueOnce(new Error('untrusted failure detail'))
    .mockResolvedValueOnce(Response.json(ready))
  renderShell('/status', fetcher)
  expect(
    await within(screen.getByRole('status')).findByText('Check failed'),
  ).toBeTruthy()
  expect(screen.queryByText('untrusted failure detail')).toBeNull()

  fireEvent.click(screen.getByRole('button', { name: 'Recheck' }))

  expect(
    await within(screen.getByRole('status')).findByText('Ready'),
  ).toBeTruthy()
  expect(fetcher).toHaveBeenCalledTimes(2)
})

test('collapses the desktop sidebar while keeping its links named and usable', async () => {
  const fetcher = vi.fn<typeof fetch>().mockResolvedValue(Response.json(ready))
  renderShell('/', fetcher)
  const sidebar = within(
    screen.getByRole('complementary', { name: 'Workspace sidebar' }),
  )
  const overview = sidebar.getByRole('link', { name: 'Overview' })
  const status = sidebar.getByRole('link', { name: 'Service status' })
  expect(overview.getAttribute('aria-current')).toBe('page')
  expect(
    screen.getByRole('link', { name: 'Skip to content' }).getAttribute('href'),
  ).toBe('#main')

  fireEvent.click(screen.getByRole('button', { name: 'Collapse sidebar' }))
  expect(
    screen
      .getByRole('button', { name: 'Expand sidebar' })
      .getAttribute('aria-expanded'),
  ).toBe('false')
  expect(status.getAttribute('title')).toBe('Service status')
  fireEvent.click(status)

  expect(status.getAttribute('aria-current')).toBe('page')
  expect(document.activeElement).toBe(screen.getByRole('main'))
  expect(
    await within(screen.getByRole('status')).findByText('Ready'),
  ).toBeTruthy()
})

test('opens mobile navigation, focuses its close button, and closes after route selection', async () => {
  const fetcher = vi.fn<typeof fetch>().mockResolvedValue(Response.json(ready))
  renderShell('/', fetcher)
  const dialog = screen.getByRole<HTMLDialogElement>('dialog', { hidden: true })
  dialog.showModal = () => {
    dialog.open = true
  }
  dialog.close = () => {
    dialog.open = false
    fireEvent(dialog, new Event('close'))
  }
  const trigger = screen.getByRole('button', { name: 'Open navigation' })

  fireEvent.click(trigger)
  expect(trigger.getAttribute('aria-expanded')).toBe('true')
  expect(document.activeElement).toBe(
    within(dialog).getByRole('button', { name: 'Close navigation' }),
  )
  fireEvent.click(within(dialog).getByRole('link', { name: 'Service status' }))

  expect(dialog.open).toBe(false)
  expect(trigger.getAttribute('aria-expanded')).toBe('false')
  expect(document.activeElement).toBe(screen.getByRole('main'))
  expect(
    await within(screen.getByRole('status')).findByText('Ready'),
  ).toBeTruthy()
})

test('persists the selected theme when the app is reopened', () => {
  const { unmount } = renderShell()
  fireEvent.change(screen.getByRole('combobox', { name: 'Color theme' }), {
    target: { value: 'dark' },
  })
  expect(document.documentElement.dataset.theme).toBe('dark')

  unmount()
  renderShell()
  const selector = screen.getByRole<HTMLSelectElement>('combobox', {
    name: 'Color theme',
  })
  expect(selector.value).toBe('dark')
  fireEvent.change(selector, { target: { value: 'light' } })
  expect(document.documentElement.dataset.theme).toBe('light')
})

test('follows system changes when System is selected and respects a manual override', () => {
  const scheme = Object.assign(new EventTarget(), { matches: true })
  vi.stubGlobal('matchMedia', (media: string) =>
    media === '(prefers-color-scheme: dark)' ? scheme : new EventTarget(),
  )
  renderShell()
  expect(document.documentElement.dataset.theme).toBe('dark')
  scheme.matches = false
  act(() => scheme.dispatchEvent(new Event('change')))
  expect(document.documentElement.dataset.theme).toBe('light')

  fireEvent.change(screen.getByRole('combobox', { name: 'Color theme' }), {
    target: { value: 'light' },
  })
  scheme.matches = true
  act(() => scheme.dispatchEvent(new Event('change')))
  expect(document.documentElement.dataset.theme).toBe('light')
})
