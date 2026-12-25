import { useState, type FormEvent } from 'react'
import { useQuery } from '@tanstack/react-query'
import { ArrowRight, FileText, Plus, Search } from 'lucide-react'
import { Link, useLocation } from 'react-router'
import { Button, Card, PageControls, buttonClasses } from '@textora/ui'
import type { ApiClient, LibraryFilters } from './api'
import { ContentPage } from './AppShell'
import { LibraryOrganization } from './LibraryOrganization'

export function documentFormat(mediaType: string) {
  if (mediaType === 'application/pdf') return 'PDF'
  if (mediaType === 'text/plain') return 'Text'
  return 'DOCX'
}

export function documentSize(bytes: number) {
  if (bytes < 1024) return `${bytes} B`
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KiB`
  if (bytes < 1024 ** 3) return `${(bytes / 1024 ** 2).toFixed(1)} MiB`
  return `${(bytes / 1024 ** 3).toFixed(1)} GiB`
}

export const documentDate = new Intl.DateTimeFormat(undefined, {
  dateStyle: 'medium',
})

export function DocumentLibrary({
  api,
  ownerId,
}: {
  api: ApiClient
  ownerId: string
}) {
  const { state } = useLocation()
  const [search, setSearch] = useState('')
  const [query, setQuery] = useState('')
  const [filters, setFilters] = useState<LibraryFilters>({})
  const [organizing, setOrganizing] = useState(false)
  const [cursors, setCursors] = useState<string[]>([])
  const cursor = cursors.at(-1)
  const library = useQuery({
    queryKey: ['documents', ownerId, 'list', query, filters, cursor],
    queryFn: ({ signal }) => api.documents(query, cursor, signal, filters),
    retry: false,
  })

  function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault()
    setCursors([])
    setQuery(search.trim())
  }

  return (
    <ContentPage
      title="Document library"
      description="Find, preview, and manage the documents you’ve added."
    >
      {state?.deleted && (
        <p role="status" className="auth-notice">
          Document deleted.
        </p>
      )}
      <div className="library-toolbar">
        <form className="library-search" role="search" onSubmit={submit}>
          <label className="sr-only" htmlFor="document-search">
            Search documents by title
          </label>
          <input
            id="document-search"
            type="search"
            placeholder="Search titles"
            maxLength={120}
            value={search}
            onChange={(event) => setSearch(event.target.value)}
          />
          <Button type="submit" variant="outline">
            <Search size={16} aria-hidden="true" /> Search
          </Button>
        </form>
        <Link to="/documents/new" className={buttonClasses()}>
          <Plus size={17} aria-hidden="true" /> Add document
        </Link>
      </div>
      <details
        className="organization-panel"
        onToggle={(event) => setOrganizing(event.currentTarget.open)}
      >
        <summary>Folders, tags, and sorting</summary>
        {organizing && (
          <LibraryOrganization
            api={api}
            ownerId={ownerId}
            filters={filters}
            onChange={(next) => {
              setCursors([])
              setFilters(next)
            }}
          />
        )}
      </details>
      {library.isPending ? (
        <p role="status">Loading your documents…</p>
      ) : library.isError ? (
        <Card className="document-card">
          <p role="alert">The library could not be loaded.</p>
          <Button variant="outline" onClick={() => void library.refetch()}>
            Retry
          </Button>
        </Card>
      ) : library.data.documents.length ? (
        <ul aria-label="Documents" className="document-list">
          {library.data.documents.map((document) => (
            <li key={document.id}>
              <Link to={`/documents/${document.id}`} className="document-row">
                <span className="status-icon">
                  <FileText size={19} aria-hidden="true" />
                </span>
                <span className="document-row-copy">
                  <strong>{document.title}</strong>
                  <span>
                    {documentFormat(document.version.mediaType)} ·{' '}
                    {documentSize(document.version.sizeBytes)} ·{' '}
                    {documentDate.format(new Date(document.createdAt))}
                  </span>
                </span>
                <ArrowRight size={18} aria-hidden="true" />
              </Link>
            </li>
          ))}
        </ul>
      ) : (
        <Card className="document-card library-empty">
          <FileText size={26} aria-hidden="true" />
          <p role="status">
            {query || cursor || filters.folder || filters.tag
              ? 'No documents found on this page.'
              : 'Your library is empty. Add a file or paste text to get started.'}
          </p>
        </Card>
      )}
      {(cursor || library.data?.nextCursor) && (
        <PageControls
          className="library-pagination"
          aria-label="Document pages"
        >
          <Button
            variant="outline"
            disabled={!cursor}
            onClick={() => setCursors((pages) => pages.slice(0, -1))}
          >
            Previous
          </Button>
          <span role="status">Page {cursors.length + 1}</span>
          <Button
            variant="outline"
            disabled={!library.data?.nextCursor}
            onClick={() => {
              const next = library.data?.nextCursor
              if (next) setCursors((pages) => [...pages, next])
            }}
          >
            Next
          </Button>
        </PageControls>
      )}
    </ContentPage>
  )
}
