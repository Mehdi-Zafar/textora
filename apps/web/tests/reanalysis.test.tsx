import { fireEvent, screen, within } from '@testing-library/react'
import { expect, test, vi } from 'vitest'
import { renderApp } from './renderApp'

const ownerId = 'dd2fcda1-bd41-4736-9ca0-2e1639c2daf6'
const jobId = 'c4391e9e-677a-412a-a6e3-f6dc4e16ffa4'
const documentId = 'ad492a4c-ed65-4c69-b301-4caadec699bd'
const versionId = 'b7bc5dbe-c02f-4559-83fd-d3f2bfc31433'
const sourceId = '8e082d54-fca3-41b5-b377-c51082253259'
const settings = {
  matchTypes: ['near-exact'],
  minimumMatchWords: 9,
  excludeBibliography: true,
  excludeQuotations: false,
  excludedSourceIds: [sourceId],
}

test('loads the original version and filters and requires fresh connected discovery consent', async () => {
  const submit = vi.fn<typeof fetch>(() =>
    Promise.resolve(Response.json({}, { status: 503 })),
  )
  renderApp(`/analysis/${jobId}/reanalyze`, (input, options) => {
    const url = String(input)
    if (url.endsWith('/auth/me'))
      return Promise.resolve(
        Response.json({ user: { id: ownerId, email: 'reader@example.test' } }),
      )
    if (url.endsWith('/configuration'))
      return Promise.resolve(
        Response.json({
          document: {
            id: documentId,
            title: 'Original paper',
            version: { id: versionId, number: 2, analysisReady: true },
          },
          settings,
          references: [
            { id: sourceId, title: 'Private notes', kind: 'source' },
          ],
          unavailableSources: 1,
          connected: {
            phrase: 'summer observation notes',
            providers: ['openalex'],
          },
        }),
      )
    if (url.endsWith('/providers'))
      return Promise.resolve(Response.json({ providers: ['openalex'] }))
    if (options?.method === 'POST') return submit(input, options)
    return Promise.resolve(Response.json({ documents: [], nextCursor: null }))
  })
  await screen.findByRole('heading', { name: 'Run a new analysis' })
  expect(
    (
      await screen.findByLabelText<HTMLInputElement>(
        'Minimum match length (words)',
      )
    ).value,
  ).toBe('9')
  expect(screen.getByText('summer observation notes')).toBeTruthy()
  const provider = await screen.findByRole<HTMLInputElement>('checkbox', {
    name: 'OpenAlex',
  })
  expect(provider.checked).toBe(false)
  const selected = screen.getByRole('list', { name: 'Selected references' })
  expect(
    within(selected).getByRole<HTMLInputElement>('checkbox', {
      name: 'Exclude Private notes from similarity score',
    }).checked,
  ).toBe(true)
  fireEvent.click(screen.getByRole('button', { name: 'Queue analysis' }))
  await vi.waitFor(() => expect(submit).toHaveBeenCalledTimes(1))
  const sent = JSON.parse(String(submit.mock.calls[0]?.[1]?.body))
  expect(sent).toEqual({
    documentId,
    versionId,
    sourceIds: [sourceId],
    referenceVersionIds: [],
    filters: settings,
  })
})
