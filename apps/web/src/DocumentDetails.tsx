import {
  lazy,
  Suspense,
  useEffect,
  useRef,
  useState,
  type FormEvent,
} from 'react'
import { useQuery, useQueryClient } from '@tanstack/react-query'
import {
  ArrowLeft,
  Download,
  FileText,
  Pencil,
  Play,
  Trash2,
} from 'lucide-react'
import { Link, useLocation, useNavigate, useParams } from 'react-router'
import { Badge, Button, Card, PageControls, buttonClasses } from '@textora/ui'
import {
  ApiError,
  type ApiClient,
  type DocumentRecord,
  type DocumentVersion,
} from './api'
import { ContentPage } from './AppShell'
import { documentDate, documentFormat, documentSize } from './DocumentLibrary'
import { DocumentOrganization } from './LibraryOrganization'

const DocumentVersions = lazy(() =>
  import('./DocumentVersions').then(({ DocumentVersions }) => ({
    default: DocumentVersions,
  })),
)
type Preview = Awaited<ReturnType<ApiClient['preview']>>

function DocumentPreview({ preview }: { preview: Preview }) {
  const [page, setPage] = useState(1)
  const [chunk, setChunk] = useState(0)
  if (preview.status === 'no_text')
    return (
      <p>
        No readable text was found across {preview.pageCount} PDF pages.
        Image-only documents need OCR before they can be previewed.
      </p>
    )
  if (preview.status !== 'ready') {
    return (
      <p>
        {preview.status === 'encrypted'
          ? 'This PDF is encrypted. Add an unlocked copy to preview its text.'
          : preview.status === 'empty'
            ? 'This document has no readable text.'
            : 'An extracted preview is unavailable for this version. You can download the original.'}
      </p>
    )
  }
  const pageSpan = preview.pages[page - 1]
  const text = pageSpan ? preview.text.slice(...pageSpan) : preview.text
  // Keep very large previews responsive without changing the saved text or page boundaries.
  const chunkSize = 20_000
  const chunks = Math.max(1, Math.ceil(text.length / chunkSize))
  const boundaries = (offset: number) =>
    /[\uDC00-\uDFFF]/u.test(text.charAt(offset)) ? offset - 1 : offset
  const display = text.slice(
    boundaries(chunk * chunkSize),
    boundaries((chunk + 1) * chunkSize),
  )
  return (
    <>
      <p className="preview-stats">
        {preview.statistics.words.toLocaleString()} words ·{' '}
        {preview.statistics.characters.toLocaleString()} UTF-16 units
      </p>
      {preview.pages.length > 0 && (
        <div className="preview-pagination">
          <label htmlFor="preview-page">PDF page</label>
          <select
            id="preview-page"
            value={page}
            onChange={(event) => {
              setPage(Number(event.target.value))
              setChunk(0)
            }}
          >
            {preview.pages.map(([start], index) => (
              <option key={`${index}-${start}`} value={index + 1}>
                {index + 1}
              </option>
            ))}
          </select>
          <span>of {preview.pages.length}</span>
        </div>
      )}
      {display ? (
        <pre
          role="group"
          tabIndex={0}
          className="preview-text"
          aria-label="Extracted document text"
        >
          {display}
        </pre>
      ) : (
        <p>This page has no readable text.</p>
      )}
      {chunks > 1 && (
        <PageControls
          className="library-pagination"
          aria-label="Text preview parts"
        >
          <Button
            variant="outline"
            disabled={chunk === 0}
            onClick={() => setChunk(chunk - 1)}
          >
            Previous text
          </Button>
          <span role="status">
            Part {chunk + 1} of {chunks}
          </span>
          <Button
            variant="outline"
            disabled={chunk + 1 >= chunks}
            onClick={() => setChunk(chunk + 1)}
          >
            Next text
          </Button>
        </PageControls>
      )}
    </>
  )
}

function Details({
  api,
  ownerId,
  document,
  version,
}: {
  api: ApiClient
  ownerId: string
  document: DocumentRecord
  version: DocumentVersion
}) {
  const client = useQueryClient()
  const { state } = useLocation()
  const navigate = useNavigate()
  const { id, title } = document
  const latest = document.version.id === version.id
  const [editing, setEditing] = useState(false)
  const [organizing, setOrganizing] = useState(false)
  const [showVersions, setShowVersions] = useState(false)
  const [newTitle, setNewTitle] = useState('')
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  const [saved, setSaved] = useState(false)
  const [deleteError, setDeleteError] = useState(false)
  const confirm = useRef<HTMLDialogElement>(null)
  const cancel = useRef<HTMLButtonElement>(null)
  const renameInput = useRef<HTMLInputElement>(null)
  const renameButton = useRef<HTMLButtonElement>(null)
  const renaming = useRef(false)
  const preview = useQuery({
    queryKey: ['documents', ownerId, 'preview', id, version.id],
    queryFn: ({ signal }) => api.preview(id, version.id, signal),
    retry: false,
  })

  useEffect(() => {
    if (editing) renameInput.current?.focus()
    else if (renaming.current) renameButton.current?.focus()
    renaming.current = editing
  }, [editing])

  async function rename(event: FormEvent<HTMLFormElement>) {
    event.preventDefault()
    if (!newTitle.trim()) {
      setError('Enter a title.')
      renameInput.current?.focus()
      return
    }
    setBusy(true)
    setError('')
    try {
      const updated = await api.renameDocument(id, newTitle.trim())
      client.setQueryData<DocumentRecord>(
        ['documents', ownerId, 'detail', id],
        (previous) => previous && updated,
      )
      void client.invalidateQueries({
        queryKey: ['documents', ownerId, 'list'],
      })
      setEditing(false)
      setSaved(true)
    } catch {
      setError('The title could not be saved. Try again.')
    } finally {
      setBusy(false)
    }
  }

  async function remove() {
    setBusy(true)
    setDeleteError(false)
    try {
      await api.deleteDocument(id)
      void client.invalidateQueries({
        queryKey: ['documents', ownerId, 'list'],
      })
      confirm.current?.close()
      void navigate('/documents', { replace: true, state: { deleted: true } })
      client.removeQueries({ queryKey: ['documents', ownerId, 'preview', id] })
      client.removeQueries({ queryKey: ['documents', ownerId, 'detail', id] })
      client.removeQueries({ queryKey: ['documents', ownerId, 'versions', id] })
      client.removeQueries({ queryKey: ['analysis', ownerId] })
    } catch (failure) {
      if (failure instanceof ApiError && failure.status === 404) {
        void client.invalidateQueries({
          queryKey: ['documents', ownerId, 'list'],
        })
        void navigate('/documents', { replace: true })
      } else setDeleteError(true)
    } finally {
      setBusy(false)
    }
  }

  return (
    <ContentPage
      title={title}
      description="Document details and extracted text."
    >
      <Link to="/documents" className="document-link">
        <ArrowLeft size={16} aria-hidden="true" /> Back to library
      </Link>
      {state?.uploaded && (
        <p role="status" className="auth-notice">
          Document added to your library.
        </p>
      )}
      {state?.versionUploaded === version.number && (
        <p role="status" className="auth-notice">
          Version {version.number} added.
        </p>
      )}
      <Card className="document-card detail-actions">
        <dl className="document-meta">
          <div>
            <dt>Format</dt>
            <dd>{documentFormat(version.mediaType)}</dd>
          </div>
          <div>
            <dt>Size</dt>
            <dd>{documentSize(version.sizeBytes)}</dd>
          </div>
          <div>
            <dt>Added</dt>
            <dd>{documentDate.format(new Date(version.createdAt))}</dd>
          </div>
          <div>
            <dt>Version</dt>
            <dd>
              {version.number}
              {latest ? ' · Latest' : ''}
            </dd>
          </div>
        </dl>
        <div className="document-actions">
          {(version.analysisReady ?? preview.data?.status === 'ready') && (
            <Link
              to={`/analysis/new?documentId=${id}${latest ? '' : `&versionId=${version.id}`}`}
              className={buttonClasses()}
            >
              <Play size={16} aria-hidden="true" /> Analyze document
            </Link>
          )}
          <Link
            to={`/analysis?documentId=${id}`}
            className={buttonClasses('outline')}
          >
            Analysis history
          </Link>
          {!latest && (
            <Link className="analysis-text-link" to={`/documents/${id}`}>
              Open latest version
            </Link>
          )}
          <a
            href={api.documentDownload(id, version.id)}
            className={buttonClasses('outline')}
          >
            <Download size={16} aria-hidden="true" /> Download original
          </a>
          <Button
            variant="outline"
            disabled={busy || editing}
            ref={renameButton}
            onClick={() => {
              setNewTitle(title)
              setSaved(false)
              setEditing(true)
            }}
          >
            <Pencil size={16} aria-hidden="true" /> Rename
          </Button>
          <Button
            className="delete-button"
            variant="outline"
            disabled={busy}
            onClick={() => {
              confirm.current?.showModal()
              cancel.current?.focus()
            }}
          >
            <Trash2 size={16} aria-hidden="true" /> Delete
          </Button>
        </div>
        <details
          className="organization-panel"
          onToggle={(event) => setOrganizing(event.currentTarget.open)}
        >
          <summary>Organize document</summary>
          {!!document.labels?.length && (
            <p>{document.labels.map(({ label }) => label.name).join(' · ')}</p>
          )}
          {organizing && (
            <DocumentOrganization
              api={api}
              ownerId={ownerId}
              document={document}
            />
          )}
        </details>
        {editing && (
          <form
            className="document-fields"
            onSubmit={(event) => void rename(event)}
          >
            <label htmlFor="rename-title">Document title</label>
            <input
              id="rename-title"
              value={newTitle}
              onChange={(event) => setNewTitle(event.target.value)}
              maxLength={255}
              required
              aria-invalid={Boolean(error) && !newTitle.trim()}
              aria-describedby={error ? 'rename-error' : undefined}
              ref={renameInput}
            />
            {error && (
              <p id="rename-error" role="alert" className="auth-error">
                {error}
              </p>
            )}
            <div className="document-actions">
              <Button type="submit" disabled={busy}>
                {busy ? 'Saving…' : 'Save title'}
              </Button>
              <Button
                variant="outline"
                disabled={busy}
                onClick={() => {
                  setEditing(false)
                  setError('')
                }}
              >
                Cancel rename
              </Button>
            </div>
          </form>
        )}
        {saved && <p role="status">Title saved.</p>}
      </Card>
      <details
        className="organization-panel"
        onToggle={(event) => setShowVersions(event.currentTarget.open)}
      >
        <summary>Versions</summary>
        {showVersions && (
          <Suspense fallback={<p role="status">Loading version controls…</p>}>
            <DocumentVersions
              api={api}
              ownerId={ownerId}
              documentId={id}
              version={version}
            />
          </Suspense>
        )}
      </details>
      <Card className="document-card detail-preview">
        <div className="preview-title">
          <FileText size={20} aria-hidden="true" />
          <h2>Text preview</h2>
          {preview.data?.status === 'ready' && (
            <Badge variant="success">Ready</Badge>
          )}
        </div>
        {preview.isPending ? (
          <p role="status">Loading preview…</p>
        ) : preview.isError ? (
          <>
            <p role="alert">The preview could not be loaded.</p>
            <Button variant="outline" onClick={() => void preview.refetch()}>
              Retry preview
            </Button>
          </>
        ) : (
          <DocumentPreview key={version.id} preview={preview.data} />
        )}
      </Card>
      <dialog
        className="document-dialog"
        aria-labelledby="delete-document-title"
        ref={confirm}
        onCancel={(event) => {
          if (busy) event.preventDefault()
        }}
      >
        <h2 id="delete-document-title">Delete this document?</h2>
        <p>
          This removes every version and its extracted text from your library.
          It also removes analyses and reports that used this document.
        </p>
        {deleteError && (
          <p role="alert" className="auth-error">
            Deletion could not be confirmed. Try again here.
          </p>
        )}
        <div className="document-actions">
          <Button
            variant="outline"
            ref={cancel}
            disabled={busy}
            onClick={() => confirm.current?.close()}
          >
            Keep document
          </Button>
          <Button
            variant="outline"
            className="delete-button"
            disabled={busy}
            onClick={() => void remove()}
          >
            {busy ? 'Deleting…' : 'Delete document'}
          </Button>
        </div>
      </dialog>
    </ContentPage>
  )
}

export function DocumentDetails({
  api,
  ownerId,
}: {
  api: ApiClient
  ownerId: string
}) {
  const { id = '', versionId } = useParams()
  const document = useQuery({
    queryKey: ['documents', ownerId, 'detail', id],
    queryFn: ({ signal }) => api.document(id, signal),
    retry: false,
    refetchOnWindowFocus: false,
  })
  const latest = document.data?.version.id
  const needsVersion = !!versionId && versionId !== latest
  const version = useQuery({
    queryKey: ['documents', ownerId, 'versions', id, 'detail', versionId],
    queryFn: ({ signal }) => api.documentVersion(id, versionId!, signal),
    enabled: document.isSuccess && needsVersion,
    retry: false,
    refetchOnWindowFocus: false,
  })
  const selected = needsVersion
    ? version.isSuccess
      ? version.data
      : undefined
    : document.data?.version
  if (document.isSuccess && selected)
    return (
      <Details
        key={id}
        api={api}
        ownerId={ownerId}
        document={document.data}
        version={selected}
      />
    )
  return (
    <ContentPage
      title="Document details"
      description="View a document in your private library."
    >
      {document.isPending || (document.isSuccess && version.isPending) ? (
        <p role="status">Loading document…</p>
      ) : (
        <>
          <p role="alert">
            {document.isSuccess
              ? 'This version could not be loaded.'
              : document.error instanceof ApiError &&
                  document.error.status === 404
                ? 'This document is unavailable.'
                : 'The document could not be loaded.'}
          </p>
          {!(
            document.error instanceof ApiError && document.error.status === 404
          ) && (
            <Button
              variant="outline"
              onClick={() =>
                void (document.isSuccess
                  ? version.refetch()
                  : document.refetch())
              }
            >
              Retry
            </Button>
          )}
        </>
      )}
      {document.isSuccess && needsVersion && (
        <Link className="document-link" to={`/documents/${id}`}>
          Open latest version
        </Link>
      )}
      <Link to="/documents" className="document-link">
        Back to library
      </Link>
    </ContentPage>
  )
}
