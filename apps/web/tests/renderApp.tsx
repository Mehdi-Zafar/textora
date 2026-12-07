import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { render } from '@testing-library/react'
import { MemoryRouter } from 'react-router'
import { App } from '../src/App'
import { createApiClient } from '../src/api'

export function renderApp(path: string, fetcher: typeof fetch) {
  const client = new QueryClient()
  return render(
    <QueryClientProvider client={client}>
      <MemoryRouter initialEntries={[path]}>
        <App api={createApiClient('/gateway', fetcher)} />
      </MemoryRouter>
    </QueryClientProvider>,
  )
}
