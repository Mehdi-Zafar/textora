import { useEffect, useRef, useState, type FormEvent } from 'react'
import {
  useInfiniteQuery,
  useQuery,
  useQueryClient,
} from '@tanstack/react-query'
import { Link, useNavigate } from 'react-router'
import { Button } from '@textora/ui'
import { ApiError, type ApiClient, type DocumentVersion } from './api'
import { documentDate, documentFormat } from './DocumentLibrary'
import type { VersionComparison } from './version-api'

type Props = {
  api: ApiClient
  ownerId: string
  documentId: string
  version: DocumentVersion
}
const number = new Intl.NumberFormat(undefined, { maximumFractionDigits: 1 })

function VersionUpload({ api, ownerId, documentId }: Omit<Props, 'version'>) {
  const client = useQueryClient()
  const navigate = useNavigate()
  const upload = useRef<AbortController | undefined>(undefined)
  const input = useRef<HTMLInputElement>(null)
  const [file, setFile] = useState<File>()
  const [error, setError] = useState('')
  const [progress, setProgress] = useState<number | null>(null)
  const [pending, setPending] = useState(false)
  useEffect(() => () => upload.current?.abort(), [])

  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault()
    if (!file || upload.current) return
    if (
      !/\.(pdf|docx|txt)$/iu.test(file.name) ||
      !file.size ||
      file.size > 10 * 1024 * 1024
    ) {
      setError('Choose a nonempty PDF, DOCX, or TXT file of up to 10 MiB.')
      return
    }
    const controller = new AbortController()
    upload.current = controller
    setPending(true)
    setProgress(null)
    setError('')
    try {
      const version = await api.uploadVersion(
        documentId,
        file,
        setProgress,
        controller.signal,
      )
      if (controller.signal.aborted) return
      client.setQueryData(
        ['documents', ownerId, 'versions', documentId, 'detail', version.id],
        version,
      )
      void client.invalidateQueries({
        queryKey: ['documents', ownerId, 'versions', documentId],
      })
      void client.invalidateQueries({
        queryKey: ['documents', ownerId, 'detail', documentId],
      })
      void client.invalidateQueries({
        queryKey: ['documents', ownerId, 'list'],
      })
      void client.invalidateQueries({
        queryKey: ['analysis', ownerId, 'documents'],
      })
      setFile(undefined)
      if (input.current) input.current.value = ''
      void navigate(`/documents/${documentId}/versions/${version.id}`, {
        state: { versionUploaded: version.number },
      })
    } catch (failure) {
      if (!controller.signal.aborted) {
        const status = failure instanceof ApiError ? failure.status : undefined
        setError(
          status === 404
            ? 'This document is unavailable.'
            : status === 409
              ? 'Your account has reached its storage limit. Delete documents you no longer need, then try again.'
              : status === 413 || status === 415 || status === 422
                ? 'Textora could not read this file within the upload and extraction limits.'
                : 'The upload could not be confirmed. Check the version history before trying again.',
        )
        void client.invalidateQueries({
          queryKey: ['documents', ownerId, 'versions', documentId],
        })
      }
    } finally {
      upload.current = undefined
      if (!controller.signal.aborted) setPending(false)
    }
  }
  return (
    <form
      className="organization-body"
      onSubmit={(event) => void submit(event)}
    >
      <label>
        File for new version
        <input
          ref={input}
          type="file"
          accept=".pdf,.docx,.txt"
          disabled={pending}
          onChange={(event) => {
            setFile(event.currentTarget.files?.[0])
            setError('')
          }}
        />
      </label>
      <div>
        <Button type="submit" disabled={pending || !file}>
          Upload new version
        </Button>
      </div>
      {pending && (
        <div className="upload-progress">
          <progress
            aria-label="Version upload progress"
            max={100}
            value={progress ?? undefined}
          />
          <p role="status">
            {progress === 100
              ? 'Extracting and saving the version…'
              : 'Uploading the version…'}
          </p>
        </div>
      )}
      {error && <p role="alert">{error}</p>}
    </form>
  )
}

function ResultSummary({
  documentId,
  side,
}: {
  documentId: string
  side: VersionComparison['before']
}) {
  const { report, versionId } = side
  return (
    <section
      className="version-result"
      aria-label={`Results for version ${side.number}`}
    >
      <h4>Version {side.number}</h4>
      {report ? (
        <>
          <p>
            {report.status === 'complete'
              ? 'Complete report'
              : 'Partial report'}{' '}
            · {documentDate.format(new Date(report.createdAt))}
          </p>
          <p>
            {report.similarityPercentage === null
              ? 'Similarity unavailable'
              : `${number.format(report.similarityPercentage)}% similarity`}
          </p>
          {report.coverage && (
            <p>
              {report.coverage.comparedSources} of{' '}
              {report.coverage.requestedSources} sources compared
            </p>
          )}
          {report.settings && (
            <dl className="version-settings">
              <div>
                <dt>Minimum match</dt>
                <dd>
                  {number.format(report.settings.minimumMatchWords)} words
                </dd>
              </div>
              <div>
                <dt>Match types</dt>
                <dd>{report.settings.matchTypes.join(', ') || 'None'}</dd>
              </div>
              <div>
                <dt>Quotations</dt>
                <dd>
                  {report.settings.excludeQuotations ? 'Excluded' : 'Included'}
                </dd>
              </div>
              <div>
                <dt>Bibliography</dt>
                <dd>
                  {report.settings.excludeBibliography
                    ? 'Excluded'
                    : 'Included'}
                </dd>
              </div>
              <div>
                <dt>Excluded sources</dt>
                <dd>{report.settings.excludedSourceCount}</dd>
              </div>
            </dl>
          )}
          <Link
            className="analysis-text-link"
            to={`/analysis/${report.jobId}/report`}
          >
            Open report for version {side.number}
          </Link>
        </>
      ) : (
        <p>No accessible saved report for this version.</p>
      )}
      <Link
        className="analysis-text-link"
        to={`/analysis?documentId=${documentId}&versionId=${versionId}`}
      >
        Analysis history for version {side.number}
      </Link>
    </section>
  )
}

function Comparison({
  comparison,
  documentId,
}: {
  comparison: VersionComparison
  documentId: string
}) {
  const { before, after, text } = comparison
  return (
    <div className="organization-body">
      <h3>Extracted text changes</h3>
      {text.status === 'unavailable' && (
        <p>Readable text is unavailable for one or both versions.</p>
      )}
      {text.status === 'identical' && <p>The extracted text is identical.</p>}
      {text.truncated && (
        <p>
          The diff shows up to the first 200 lines or 12,000 UTF-16 units of
          each version. Changes can continue past this preview.
        </p>
      )}
      {text.status === 'different' &&
        text.changes.every((change) => change.kind === 'unchanged') && (
          <p>The extracted text differs beyond this preview.</p>
        )}
      {text.changes.length > 0 && (
        <ol className="version-diff" aria-label="Text changes in order">
          {text.changes.map(({ kind, text }, index) => (
            <li key={index} data-change={kind}>
              <span>
                {kind === 'removed'
                  ? 'Removed'
                  : kind === 'added'
                    ? 'Added'
                    : 'Unchanged'}
              </span>
              <pre>{text}</pre>
            </li>
          ))}
        </ol>
      )}
      <h3>Saved analysis results</h3>
      <p>Each result uses the sources and settings saved with that report.</p>
      <div className="version-results">
        <ResultSummary documentId={documentId} side={before} />
        <ResultSummary documentId={documentId} side={after} />
      </div>
    </div>
  )
}

export function DocumentVersions({ api, ownerId, documentId, version }: Props) {
  const root = ['documents', ownerId, 'versions', documentId]
  const history = useInfiniteQuery({
    queryKey: [...root, 'list'],
    initialPageParam: undefined as number | undefined,
    queryFn: ({ pageParam, signal }) =>
      api.documentVersions(documentId, pageParam, signal),
    getNextPageParam: (page) => page.nextCursor ?? undefined,
    retry: false,
  })
  const rows = history.data?.pages.flatMap((page) => page.versions) ?? []
  const [baseline, setBaseline] = useState<string>()
  const [target, setTarget] = useState<string>()
  const after = target ?? rows[0]?.id ?? version.id
  const before =
    baseline ??
    (version.id !== after
      ? version.id
      : rows.find((item) => item.id !== after)?.id) ??
    ''
  const [selection, setSelection] = useState<{
    before: string
    after: string
  }>()
  const comparison = useQuery({
    queryKey: [...root, 'compare', selection?.before, selection?.after],
    queryFn: ({ signal }) =>
      api.compareDocumentVersions(
        documentId,
        selection!.before,
        selection!.after,
        signal,
      ),
    enabled: !!selection,
    retry: false,
  })

  return (
    <div className="organization-body">
      <VersionUpload api={api} ownerId={ownerId} documentId={documentId} />
      {history.isPending && <p role="status">Loading version history…</p>}
      {history.isError && (
        <div className="analysis-actions">
          <p role="alert">Version history could not be loaded.</p>
          <Button variant="outline" onClick={() => void history.refetch()}>
            Retry history
          </Button>
        </div>
      )}
      {!!rows.length && (
        <ul className="batch-outcomes" aria-label="Document versions">
          {rows.map((row, index) => (
            <li key={row.id}>
              <Link
                className="analysis-text-link"
                aria-current={version.id === row.id ? 'page' : undefined}
                to={`/documents/${documentId}/versions/${row.id}`}
              >
                Version {row.number}
              </Link>
              <span>
                {documentFormat(row.mediaType)} ·{' '}
                {documentDate.format(new Date(row.createdAt))}
                {index === 0 ? ' · Latest' : ''}
              </span>
            </li>
          ))}
        </ul>
      )}
      {history.hasNextPage && (
        <div>
          <Button
            variant="outline"
            disabled={history.isFetching}
            onClick={() => void history.fetchNextPage()}
          >
            Load older versions
          </Button>
        </div>
      )}
      {rows.length > 1 && (
        <form
          className="organization-controls"
          onSubmit={(event) => {
            event.preventDefault()
            if (before && after && before !== after) {
              if (selection?.before === before && selection.after === after)
                void comparison.refetch()
              else setSelection({ before, after })
            }
          }}
        >
          <label>
            Base version
            <select
              value={before}
              onChange={(event) => {
                setBaseline(event.target.value)
                setSelection(undefined)
              }}
            >
              {rows.map(({ id, number }) => (
                <option key={id} value={id}>
                  Version {number}
                </option>
              ))}
              {!rows.some(({ id }) => id === version.id) && (
                <option value={version.id}>Version {version.number}</option>
              )}
            </select>
          </label>
          <label>
            Comparison version
            <select
              value={after}
              onChange={(event) => {
                setTarget(event.target.value)
                setSelection(undefined)
              }}
            >
              {rows.map(({ id, number }) => (
                <option key={id} value={id}>
                  Version {number}
                </option>
              ))}
              {!rows.some(({ id }) => id === version.id) && (
                <option value={version.id}>Version {version.number}</option>
              )}
            </select>
          </label>
          <Button
            type="submit"
            disabled={
              !before || !after || before === after || comparison.isFetching
            }
          >
            Compare versions
          </Button>
        </form>
      )}
      {comparison.isFetching && <p role="status">Comparing versions…</p>}
      {comparison.isError && (
        <div className="analysis-actions">
          <p role="alert">These versions could not be compared.</p>
          <Button variant="outline" onClick={() => void comparison.refetch()}>
            Retry comparison
          </Button>
        </div>
      )}
      {comparison.isSuccess && (
        <Comparison comparison={comparison.data} documentId={documentId} />
      )}
    </div>
  )
}
