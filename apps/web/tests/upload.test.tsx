import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { fireEvent, render, screen } from '@testing-library/react'
import { MemoryRouter } from 'react-router'
import { expect, test, vi } from 'vitest'
import { ApiError, createApiClient, type ApiClient } from '../src/api'
import { UploadPage } from '../src/UploadPage'

function renderUpload(uploadDocument: ApiClient['uploadDocument']) {
  const api = { ...createApiClient(), uploadDocument }
  return render(
    <QueryClientProvider client={new QueryClient()}>
      <MemoryRouter>
        <UploadPage api={api} ownerId="test-user" />
      </MemoryRouter>
    </QueryClientProvider>,
  )
}

test('validates a dropped file, shows upload progress and allows retry after a service error', async () => {
  let retry!: (error: Error) => void
  const upload = vi
    .fn<ApiClient['uploadDocument']>()
    .mockImplementation((_payload, progress) => {
      progress(100)
      return new Promise((_resolve, reject) => {
        retry = reject
      })
    })
  const { container } = renderUpload(upload)
  const drop = container.querySelector('.upload-drop')!
  fireEvent.drop(drop, {
    dataTransfer: { files: [new File(['csv'], 'notes.csv')] },
  })
  expect(screen.getByRole('alert').textContent).toBe(
    'Choose a PDF, DOCX, or TXT file.',
  )
  const file = new File(['notes'], 'notes.txt', { type: 'text/plain' })
  fireEvent.drop(drop, { dataTransfer: { files: [file] } })
  fireEvent.click(screen.getByRole('button', { name: 'Add document' }))
  expect((await screen.findByRole('progressbar')).getAttribute('value')).toBe(
    '100',
  )
  expect(screen.getByText('Extracting text and saving…')).toBeTruthy()
  expect(upload).toHaveBeenCalledWith(
    { file },
    expect.any(Function),
    expect.any(AbortSignal),
  )
  retry(new ApiError('SERVICE_UNAVAILABLE', 503))
  await screen.findByText(
    'Document processing is temporarily unavailable. Try again shortly.',
  )
  expect(screen.getByText('Selected notes.txt')).toBeTruthy()
  expect(
    (screen.getByRole('button', { name: 'Add document' }) as HTMLButtonElement)
      .disabled,
  ).toBe(false)
})

test('explains when an account limit blocks an upload and keeps the selected file', async () => {
  const { container } = renderUpload(() =>
    Promise.reject(new ApiError('STORAGE_LIMIT_REACHED', 409)),
  )
  fireEvent.drop(container.querySelector('.upload-drop')!, {
    dataTransfer: { files: [new File(['notes'], 'notes.txt')] },
  })
  fireEvent.click(screen.getByRole('button', { name: 'Add document' }))
  await screen.findByText(
    'Your account has reached its storage or document limit. Delete documents you no longer need, then try again.',
  )
  expect(screen.getByText('Selected notes.txt')).toBeTruthy()
})
