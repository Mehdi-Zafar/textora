import './zod-config'
import { StrictMode } from 'react'
import { createRoot } from 'react-dom/client'
import { BrowserRouter } from 'react-router'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { App } from './App'
import { createApiClient } from './api'
import './styles.css'

const container = document.getElementById('root')
if (!container) throw new Error('The Textora root element is missing.')

const api = createApiClient(import.meta.env.VITE_API_BASE_URL)
const queryClient = new QueryClient()

createRoot(container).render(
  <StrictMode>
    <QueryClientProvider client={queryClient}>
      <BrowserRouter>
        <App api={api} />
      </BrowserRouter>
    </QueryClientProvider>
  </StrictMode>,
)
