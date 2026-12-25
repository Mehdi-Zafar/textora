import { fireEvent, screen, within } from '@testing-library/react'
import { expect, test, vi } from 'vitest'
import { renderApp } from './renderApp'

const user = {
  id: 'dd2fcda1-bd41-4736-9ca0-2e1639c2daf6',
  email: 'reader@example.test',
}
const jobId = 'c4391e9e-677a-412a-a6e3-f6dc4e16ffa4'
const partialId = '05085a12-55f0-4d73-a3ca-392271c2d79c'
const documentId = 'ad492a4c-ed65-4c69-b301-4caadec699bd'
const createdAt = '2026-12-20T12:00:00.000Z'
const empty = {
  ownerId: user.id,
  counts: { documents: 0, analyses: 0, activeAnalyses: 0, reports: 0 },
  reports: [],
  activity: [],
}

function serveDashboard(fetchDashboard: () => Response) {
  renderApp('/dashboard', (input) =>
    Promise.resolve(
      String(input).endsWith('/auth/me')
        ? Response.json({ user })
        : fetchDashboard(),
    ),
  )
}

test('shows zero counts and a document action for an empty workspace', async () => {
  serveDashboard(() => Response.json(empty))
  await screen.findByText('Add a document to start your workspace activity.')
  expect(
    screen.getByRole('heading', { level: 1, name: 'Dashboard' }),
  ).toBeTruthy()
  expect(
    screen.getAllByRole('definition').map((count) => count.textContent),
  ).toEqual(['0', '0', '0', '0'])
  expect(
    screen.getByText('Saved reports will appear after you run an analysis.'),
  ).toBeTruthy()
  expect(
    screen.getByRole('link', { name: 'Add document' }).getAttribute('href'),
  ).toBe('/documents/new')
  expect(screen.queryByRole('link', { name: 'New analysis' })).toBeNull()
})

test('renders report coverage, true zero similarity and links to persisted activity', async () => {
  serveDashboard(() =>
    Response.json({
      ...empty,
      counts: { documents: 1, analyses: 3, activeAnalyses: 1, reports: 2 },
      reports: [
        {
          jobId,
          title: 'Research paper',
          versionNumber: 2,
          createdAt,
          status: 'complete',
          similarityPercentage: 0,
          coverage: { comparedSources: 1, requestedSources: 1 },
        },
        {
          jobId: partialId,
          title: 'Incomplete review',
          versionNumber: 1,
          createdAt,
          status: 'partial',
          similarityPercentage: null,
          coverage: null,
        },
      ],
      activity: [
        {
          kind: 'report-saved',
          id: jobId,
          title: 'Research paper',
          at: createdAt,
        },
        {
          kind: 'analysis-queued',
          id: jobId,
          title: 'Research paper',
          at: createdAt,
        },
        {
          kind: 'document-added',
          id: documentId,
          title: 'Research paper',
          at: createdAt,
        },
      ],
    }),
  )
  const reports = within(
    await screen.findByRole('list', { name: 'Saved report summaries' }),
  )
  expect(
    reports.getByRole('link', { name: /Research paper/ }).getAttribute('href'),
  ).toBe(`/analysis/${jobId}/report`)
  expect(reports.getByText('0% similarity')).toBeTruthy()
  expect(reports.getByText('Similarity unavailable')).toBeTruthy()
  expect(reports.getByText('1 of 1 sources compared')).toBeTruthy()
  const activity = within(
    screen.getByRole('list', { name: 'Workspace activity' }),
  )
  expect(
    activity.getAllByRole('link').map((link) => link.getAttribute('href')),
  ).toEqual([
    `/analysis/${jobId}/report`,
    `/analysis/${jobId}`,
    `/documents/${documentId}`,
  ])
})

test('keeps mismatched account data hidden and retries the dashboard request', async () => {
  const fetchDashboard = vi
    .fn()
    .mockReturnValueOnce(
      Response.json({
        ...empty,
        ownerId: documentId,
        counts: { ...empty.counts, documents: 5 },
      }),
    )
    .mockReturnValueOnce(Response.json(empty))
  serveDashboard(fetchDashboard)
  expect((await screen.findByRole('alert')).textContent).toBe(
    'The dashboard could not be loaded.',
  )
  expect(screen.queryByRole('definition')).toBeNull()
  fireEvent.click(screen.getByRole('button', { name: 'Retry dashboard' }))
  await screen.findByText('Add a document to start your workspace activity.')
  expect(fetchDashboard).toHaveBeenCalledTimes(2)
})
