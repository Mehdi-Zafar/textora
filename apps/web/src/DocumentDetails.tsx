import { useEffect, useRef, useState, type FormEvent } from 'react'
import { useQuery, useQueryClient } from '@tanstack/react-query'
import { ArrowLeft, Download, FileText, Pencil, Trash2 } from 'lucide-react'
import { Link, useLocation, useNavigate, useParams } from 'react-router'
import { Badge, Button, Card, buttonClasses } from '@textora/ui'
import { ApiError, type ApiClient, type DocumentRecord } from './api'
import { ContentPage } from './AppShell'
import { documentDate, documentFormat, documentSize } from './DocumentLibrary'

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
        <nav className="library-pagination" aria-label="Text preview parts">
          <Button
            variant="outline"
            disabled={chunk === 0}
            onClick={() => setChunk(chunk - 1)}
          >
            Previous text
          </Button>
          <span>
            Part {chunk + 1} of {chunks}
          </span>
          <Button
            variant="outline"
            disabled={chunk + 1 >= chunks}
            onClick={() => setChunk(chunk + 1)}
          >
            Next text
          </Button>
        </nav>
      )}
    </>
  )
}

function Details({
  api,
  ownerId,
  document,
}: {
  api: ApiClient
  ownerId: string
  document: DocumentRecord
}) {
  const client = useQueryClient()
  const { state } = useLocation()
  const navigate = useNavigate()
  const { id, title, version } = document
  const [editing, setEditing] = useState(false)
  const [newTitle, setNewTitle] = useState('')
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  const [saved, setSaved] = useState(false)
  const [deleteError, setDeleteError] = useState(false)
  const confirm = useRef<HTMLDialogElement>(null)
  const cancel = useRef<HTMLButtonElement>(null)
  const renameInput = useRef<HTMLInputElement>(null)
  const renameButton = useRef<HTMLButtonElement>(null)
  const preview = useQuery({
    queryKey: ['documents', ownerId, 'preview', id, version.id],
    queryFn: ({ signal }) => api.preview(id, version.id, signal),
    retry: false,
  })

  useEffect(() => {
    if (editing) renameInput.current?.focus()
    else if (saved) renameButton.current?.focus()
  }, [editing, saved])

  async function rename(event: FormEvent<HTMLFormElement>) {
    event.preventDefault()
    if (!newTitle.trim()) {
      setError('Enter a title.')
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
            <dd>{documentDate.format(new Date(document.createdAt))}</dd>
          </div>
          <div>
            <dt>Version</dt>
            <dd>{version.number}</dd>
          </div>
        </dl>
        <div className="document-actions">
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
              ref={renameInput}
            />
            {error && (
              <p role="alert" className="auth-error">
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
          This removes the original file and its extracted text from your
          library.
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
  const { id = '' } = useParams()
  const document = useQuery({
    queryKey: ['documents', ownerId, 'detail', id],
    queryFn: ({ signal }) => api.document(id, signal),
    retry: false,
    refetchOnWindowFocus: false,
  })
  if (document.isSuccess)
    return (
      <Details key={id} api={api} ownerId={ownerId} document={document.data} />
    )
  return (
    <ContentPage
      title="Document details"
      description="View a document in your private library."
    >
      {document.isPending ? (
        <p role="status">Loading document…</p>
      ) : (
        <>
          <p role="alert">
            {document.error instanceof ApiError && document.error.status === 404
              ? 'This document is unavailable.'
              : 'The document could not be loaded.'}
          </p>
          {!(
            document.error instanceof ApiError && document.error.status === 404
          ) && (
            <Button variant="outline" onClick={() => void document.refetch()}>
              Retry
            </Button>
          )}
        </>
      )}
      <Link to="/documents" className="document-link">
        Back to library
      </Link>
    </ContentPage>
  )
}
