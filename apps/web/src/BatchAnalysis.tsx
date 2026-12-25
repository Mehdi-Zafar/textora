import { useRef, useState, type FormEvent } from 'react'
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { Link, useNavigate, useParams } from 'react-router'
import { Badge, Button, Card } from '@textora/ui'
import { ApiError, type ApiClient, type DocumentRecord } from './api'
import { ContentPage } from './AppShell'
import { documentDate } from './DocumentLibrary'
import { DocumentPicker, PrivateSourcePicker, type Choice } from './NewAnalysis'

type Props = { api: ApiClient; ownerId: string }
const maxDocuments = 5

export function BatchAnalysis({ api, ownerId }: Props) {
  const navigate = useNavigate()
  const client = useQueryClient()
  const [documents, setDocuments] = useState<DocumentRecord[]>([])
  const [references, setReferences] = useState<Choice[]>([])
  const [collection, setCollection] = useState<'document' | 'source'>('source')
  const request = useRef<{ input: string; id: string } | undefined>(undefined)
  const documentsHeading = useRef<HTMLHeadingElement>(null)
  const referencesHeading = useRef<HTMLHeadingElement>(null)
  const creation = useMutation({
    mutationFn: api.startAnalysisBatch,
    onSuccess: ({ batchId }) => {
      void client.invalidateQueries({ queryKey: ['analysis', ownerId] })
      void client.invalidateQueries({ queryKey: ['dashboard', ownerId] })
      void navigate(`/analysis/batches/${batchId}`)
    },
  })
  const pending = creation.isPending
  const checkedDocuments = documents.map(({ id }) => id)

  function toggle(choice: Choice) {
    setReferences((items) =>
      items.some(({ id }) => id === choice.id)
        ? items.filter(({ id }) => id !== choice.id)
        : [...items, choice],
    )
  }

  function submit(event: FormEvent) {
    event.preventDefault()
    if (pending || !documents.length || !references.length) return
    const input = {
      documents: documents.map(({ id, version }) => ({
        documentId: id,
        versionId: version.id,
      })),
      sourceIds: references
        .filter((item) => item.kind === 'source')
        .map(({ id }) => id),
      referenceVersionIds: references
        .filter((item) => item.kind === 'document')
        .map(({ id }) => id),
    }
    const key = JSON.stringify(input)
    if (request.current?.input !== key)
      request.current = { input: key, id: crypto.randomUUID() }
    creation.mutate({ ...input, batchId: request.current.id })
  }

  return (
    <ContentPage
      title="Batch analysis"
      description="Compare up to five documents against the same private references using the default match settings."
    >
      <div className="analysis-actions analysis-page-actions">
        <Link className="analysis-text-link" to="/analysis">
          Analysis history
        </Link>
        <Link className="analysis-text-link" to="/analysis/batches">
          Recent batches
        </Link>
      </div>
      <form className="analysis-stack" onSubmit={submit}>
        <Card className="document-card">
          <h2 ref={documentsHeading} tabIndex={-1}>
            Documents to analyze
          </h2>
          <p aria-live="polite">
            {documents.length} of {maxDocuments} selected
          </p>
          <DocumentPicker
            api={api}
            ownerId={ownerId}
            kind="batch"
            disabled={pending}
            selected={references}
            checkedDocuments={checkedDocuments}
            pickLimit={maxDocuments}
            onPick={(document) => {
              if (checkedDocuments.includes(document.id))
                setDocuments(documents.filter(({ id }) => id !== document.id))
              else {
                setDocuments([...documents, document])
                setReferences(
                  references.filter(({ id }) => id !== document.version.id),
                )
              }
            }}
          />
          {documents.length > 0 && (
            <ul className="analysis-selected" aria-label="Selected submissions">
              {documents.map(({ id, title }) => (
                <li key={id}>
                  <span>{title}</span>
                  <Button
                    variant="outline"
                    disabled={pending}
                    aria-label={`Remove submission ${title}`}
                    onClick={() => {
                      setDocuments(documents.filter((item) => item.id !== id))
                      documentsHeading.current?.focus()
                    }}
                  >
                    Remove
                  </Button>
                </li>
              ))}
            </ul>
          )}
        </Card>
        <Card className="document-card">
          <h2 ref={referencesHeading} tabIndex={-1}>
            Shared references
          </h2>
          <fieldset className="upload-options" disabled={pending}>
            <legend>Reference collection</legend>
            <label>
              <input
                type="radio"
                name="batch-collection"
                checked={collection === 'source'}
                onChange={() => setCollection('source')}
              />{' '}
              Private sources
            </label>
            <label>
              <input
                type="radio"
                name="batch-collection"
                checked={collection === 'document'}
                onChange={() => setCollection('document')}
              />{' '}
              Library documents
            </label>
          </fieldset>
          {collection === 'source' ? (
            <PrivateSourcePicker
              api={api}
              ownerId={ownerId}
              disabled={pending}
              selected={references}
              toggle={toggle}
            />
          ) : (
            <DocumentPicker
              api={api}
              ownerId={ownerId}
              kind="reference"
              disabled={pending}
              selected={references}
              checkedDocuments={checkedDocuments}
              onPick={(item) =>
                toggle({
                  id: item.version.id,
                  title: item.title,
                  kind: 'document',
                })
              }
            />
          )}
          {references.length > 0 && (
            <ul
              className="analysis-selected"
              aria-label="Selected batch references"
            >
              {references.map((reference) => (
                <li key={reference.id}>
                  <span>{reference.title}</span>
                  <Button
                    variant="outline"
                    disabled={pending}
                    aria-label={`Remove reference ${reference.title}`}
                    onClick={() => {
                      toggle(reference)
                      referencesHeading.current?.focus()
                    }}
                  >
                    Remove
                  </Button>
                </li>
              ))}
            </ul>
          )}
        </Card>
        <div className="analysis-actions">
          <Button
            type="submit"
            disabled={pending || !documents.length || !references.length}
          >
            {pending ? 'Queuing…' : 'Queue batch'}
          </Button>
          {creation.isError && (
            <p role="alert">
              {creation.error instanceof ApiError &&
              creation.error.status === 409
                ? 'This request is already associated with another selection. Check recent batches.'
                : 'The batch could not be confirmed. Retry this selection or check recent batches.'}
            </p>
          )}
        </div>
      </form>
    </ContentPage>
  )
}

export function RecentAnalysisBatches({ api, ownerId }: Props) {
  const batches = useQuery({
    queryKey: ['analysis', ownerId, 'batches'],
    queryFn: ({ signal }) => api.analysisBatches(signal),
    retry: false,
  })
  return (
    <ContentPage title="Recent batches">
      <div className="analysis-actions analysis-page-actions">
        <Link className="analysis-text-link" to="/analysis">
          Analysis history
        </Link>
        <Link className="analysis-text-link" to="/analysis/batch">
          New batch
        </Link>
      </div>
      {batches.isPending && <p role="status">Loading batches…</p>}
      {batches.isError && (
        <Card className="document-card">
          <p role="alert">Recent batches could not be loaded.</p>
          <Button variant="outline" onClick={() => void batches.refetch()}>
            Retry
          </Button>
        </Card>
      )}
      {batches.isSuccess &&
        (batches.data.length ? (
          <ul className="document-list" aria-label="Recent analysis batches">
            {batches.data.map(({ batchId, createdAt, itemCount }) => (
              <li key={batchId}>
                <Link
                  className="document-row"
                  to={`/analysis/batches/${batchId}`}
                >
                  Batch from {new Date(createdAt).toLocaleString()} ·{' '}
                  {itemCount} {itemCount === 1 ? 'item' : 'items'}
                </Link>
              </li>
            ))}
          </ul>
        ) : (
          <p>Queued batches will appear here.</p>
        ))}
    </ContentPage>
  )
}

const rejected = {
  404: 'The document or a reference was unavailable.',
  409: 'This document was already included in the batch.',
  422: 'The document and references could not be compared.',
  429: 'The active analysis limit was reached.',
}
const active = ['queued', 'preparing', 'comparing', 'scoring']

export function BatchProgress({ api, ownerId }: Props) {
  const { batchId = '' } = useParams()
  const progress = useQuery({
    queryKey: ['analysis', ownerId, 'batch', batchId],
    queryFn: ({ signal }) => api.analysisBatch(batchId, signal),
    retry: false,
    refetchInterval: ({ state }) =>
      state.error
        ? false
        : state.data?.items.some(
              (item) => item.status === 'job' && active.includes(item.state),
            )
          ? 1800
          : false,
  })
  const items = progress.isError ? undefined : progress.data?.items
  return (
    <ContentPage title="Batch progress">
      <div className="analysis-actions analysis-page-actions">
        <Link className="analysis-text-link" to="/analysis/batches">
          Recent batches
        </Link>
        <Link className="analysis-text-link" to="/analysis/batch">
          New batch
        </Link>
      </div>
      {progress.isPending && <p role="status">Loading batch progress…</p>}
      {progress.isError && (
        <Card className="document-card">
          <p role="alert">
            {progress.error instanceof ApiError && progress.error.status === 404
              ? 'This batch is unavailable.'
              : 'Batch progress could not be loaded.'}
          </p>
          <Button variant="outline" onClick={() => void progress.refetch()}>
            Refresh progress
          </Button>
        </Card>
      )}
      {items && (
        <Card className="document-card">
          {progress.data && (
            <p>
              Queued {documentDate.format(new Date(progress.data.createdAt))}
            </p>
          )}
          <p role="status">
            {
              items.filter(
                (item) => item.status === 'job' && active.includes(item.state),
              ).length
            }{' '}
            active out of {items.length} items.
          </p>
          <ol className="batch-outcomes" aria-label="Batch outcomes">
            {items.map((item) => (
              <li key={item.index}>
                {item.status === 'job' ? (
                  <>
                    <Link
                      className="analysis-text-link"
                      to={`/analysis/${item.jobId}`}
                    >
                      {item.title}
                    </Link>
                    <div>
                      <Badge
                        variant={
                          item.state === 'complete'
                            ? 'success'
                            : item.state === 'failed'
                              ? 'error'
                              : 'neutral'
                        }
                      >
                        {item.state}
                      </Badge>
                    </div>
                  </>
                ) : (
                  <p>
                    Item {item.index + 1}.{' '}
                    {item.status === 'rejected'
                      ? rejected[item.reason]
                      : 'This analysis is unavailable.'}
                  </p>
                )}
              </li>
            ))}
          </ol>
        </Card>
      )}
    </ContentPage>
  )
}
