import { fireEvent, screen, within } from '@testing-library/react'
import { expect, test, vi } from 'vitest'
import { renderApp } from './renderApp'

const user = {
  id: 'dd2fcda1-bd41-4736-9ca0-2e1639c2daf6',
  email: 'reader@example.test',
}
const unavailable = () => new Response(null, { status: 503 })
// The page modules load on first use.
const lazyPage = { timeout: 5_000 }

test('shows account usage, reached limits and the retention period after a retry', async () => {
  const usage = vi
    .fn<() => Response>()
    .mockReturnValueOnce(unavailable())
    .mockReturnValue(
      Response.json({
        storageBytes: { used: 1536 * 1024, limit: 1024 ** 3 },
        documents: { used: 1000, limit: 1000 },
        sources: { used: 0, limit: 500 },
        activeAnalyses: { used: 2, limit: 10 },
        analysisRetentionDays: 1,
      }),
    )
  renderApp('/account', (input) => {
    const url = String(input)
    return Promise.resolve(
      url.endsWith('/auth/me')
        ? Response.json({ user })
        : url.endsWith('/account/usage')
          ? usage()
          : unavailable(),
    )
  })
  const panel = within(
    await screen.findByRole('region', { name: 'Usage and limits' }, lazyPage),
  )
  fireEvent.click(
    await panel.findByRole('button', { name: 'Retry loading usage' }),
  )
  await panel.findByText('1.5 MiB of 1.0 GiB')
  expect(
    panel.getAllByRole('definition').map((value) => value.textContent),
  ).toEqual([
    '1.5 MiB of 1.0 GiB',
    '1,000 of 1,000Limit reached',
    '0 of 500',
    '2 of 10',
  ])
  expect(
    panel.getByText(
      'Finished analyses and their reports are deleted after 1 day. Export any report you want to keep.',
    ),
  ).toBeTruthy()
})

test.each([
  [
    {
      lastRunAt: null,
      complete: null,
      lastCompleteAt: null,
      unknownFiles: null,
    },
    ['No observation yet', 'Unknown'],
  ],
  [
    {
      lastRunAt: '2026-12-25T12:00:00.000Z',
      complete: false,
      lastCompleteAt: null,
      unknownFiles: 3,
    },
    ['Incomplete', 'None', '3'],
  ],
])(
  'shows storage totals and cleanup state %#',
  async (maintenance, expected) => {
    renderApp('/admin', (input) =>
      Promise.resolve(
        String(input).endsWith('/auth/me')
          ? Response.json({ user: { ...user, admin: true } })
          : Response.json({
              observedAt: '2026-12-25T12:01:00.000Z',
              services: {
                api: 'ready',
                postgresql: 'ready',
                analyzer: 'ready',
                storage: 'ready',
                redis: 'unknown',
              },
              worker: {
                status: 'unobserved',
                observedAt: null,
                dispatch: 'unknown',
              },
              backlog: {
                queued: 0,
                readyToDispatch: 0,
                running: 0,
                expiredLeases: 0,
                complete: 0,
                partial: 0,
                failed: 0,
                canceled: 0,
                oldestQueuedAt: null,
              },
              accounts: { active: 1, administrators: 1, pendingDeletion: 0 },
              stored: { documents: 12, sources: 4, documentBytes: 2048 },
              maintenance,
              providers: [],
              audit: [],
            }),
      ),
    )
    const panel = within(
      await screen.findByRole(
        'region',
        { name: 'Storage and cleanup' },
        lazyPage,
      ),
    )
    expect(panel.getByText('12')).toBeTruthy()
    expect(panel.getByText('2.0 KiB')).toBeTruthy()
    for (const text of expected) expect(panel.getByText(text)).toBeTruthy()
  },
)
