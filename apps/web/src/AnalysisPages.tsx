import { useRef, useState } from 'react'
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import {
  ArrowLeft,
  ArrowRight,
  Download,
  FileText,
  Plus,
  RefreshCw,
} from 'lucide-react'
import { Link, useParams, useSearchParams } from 'react-router'
import { Badge, Button, Card, PageControls, buttonClasses } from '@textora/ui'
import { ApiError, type ApiClient, type ReportFormat } from './api'
import {
  providerNames,
  type AnalysisFilters,
  type AnalysisJob,
  type ReportOverview,
} from './analysis-api'
import { ContentPage } from './AppShell'
import { documentDate } from './DocumentLibrary'
import { ReportReader } from './ReportReader'
import { ReportFilters } from './ReportFilters'
import { ReportSharing } from './ReportSharing'
import { SemanticCandidates } from './SemanticCandidates'
import type { ReportView } from './report-view-api'

type Props = { api: ApiClient; ownerId: string }
const labels: Record<AnalysisJob['state'], string> = {
  queued: 'Queued',
  preparing: 'Preparing text',
  comparing: 'Comparing references',
  scoring: 'Calculating score',
  complete: 'Complete',
  partial: 'Partial',
  failed: 'Failed',
  canceled: 'Canceled',
}
const stages = ['queued', 'preparing', 'comparing', 'scoring'] as const
const explanations: Record<string, string> = {
  INPUT_UNAVAILABLE: 'The document or reference text is unavailable.',
  INPUT_LIMIT: 'The text exceeded the local analysis limit.',
  WORKER_INTERRUPTED: 'The worker was interrupted.',
  ANALYSIS_UNAVAILABLE: 'The local analyzer could not finish the comparison.',
}
function active(state: AnalysisJob['state']) {
  return (
    state === 'queued' ||
    state === 'preparing' ||
    state === 'comparing' ||
    state === 'scoring'
  )
}
function badgeVariant(state: AnalysisJob['state']) {
  return state === 'complete'
    ? 'success'
    : state === 'failed'
      ? 'error'
      : 'neutral'
}
function missing(error: unknown) {
  return error instanceof ApiError && error.status === 404
}

export function AnalysisHistory({ api, ownerId }: Props) {
  const [pages, setPages] = useState<string[]>([])
  const [search] = useSearchParams()
  const documentId = search.get('documentId') ?? undefined
  const versionId = search.get('versionId') ?? undefined
  const filters = documentId
    ? `?documentId=${encodeURIComponent(documentId)}${versionId ? `&versionId=${encodeURIComponent(versionId)}` : ''}`
    : ''
  const cursor = pages.at(-1)
  const history = useQuery({
    queryKey: ['analysis', ownerId, 'history', cursor, documentId, versionId],
    queryFn: ({ signal }) =>
      api.analysisHistory(cursor, signal, documentId, versionId),
    retry: false,
  })
  const next = history.data?.nextCursor
  return (
    <ContentPage
      title={
        versionId
          ? 'Version analysis history'
          : documentId
            ? 'Document analysis history'
            : 'Analyses'
      }
      description="Follow your queued analyses and open saved similarity reports."
    >
      <div className="analysis-actions analysis-page-actions">
        <Link to={`/analysis/new${filters}`} className={buttonClasses()}>
          <Plus size={18} aria-hidden="true" /> New analysis
        </Link>
        {documentId ? (
          <Link
            className="analysis-text-link"
            to={
              versionId
                ? `/analysis?documentId=${encodeURIComponent(documentId)}`
                : '/analysis'
            }
          >
            {versionId ? 'All versions' : 'All analyses'}
          </Link>
        ) : (
          <>
            <Link to="/analysis/batch" className={buttonClasses('outline')}>
              Batch analysis
            </Link>
            <Link to="/analysis/batches" className="analysis-text-link">
              Recent batches
            </Link>
          </>
        )}
      </div>
      {history.isPending ? (
        <p role="status">Loading analyses…</p>
      ) : history.isError ? (
        <Card className="document-card">
          <p role="alert">Analysis history could not be loaded.</p>
          <div className="analysis-actions">
            <Button variant="outline" onClick={() => void history.refetch()}>
              Retry history
            </Button>
            {cursor && (
              <Button variant="outline" onClick={() => setPages([])}>
                First page
              </Button>
            )}
          </div>
        </Card>
      ) : history.data.jobs.length ? (
        <ul className="document-list" aria-label="Analysis history">
          {history.data.jobs.map((job) => (
            <li key={job.jobId}>
              <Link
                className="document-row analysis-history-row"
                to={`/analysis/${job.jobId}`}
              >
                <FileText
                  size={20}
                  aria-hidden="true"
                  className="analysis-icon"
                />
                <span className="document-row-copy">
                  <strong>{job.documentTitle}</strong>
                  <span>
                    {documentDate.format(new Date(job.createdAt))} · Version{' '}
                    {job.versionNumber}
                  </span>
                </span>
                <Badge variant={badgeVariant(job.state)}>
                  {labels[job.state]}
                </Badge>
              </Link>
            </li>
          ))}
        </ul>
      ) : (
        <Card className="document-card">
          <p>
            {cursor
              ? 'There are no analyses on this page.'
              : 'Analyses you queue will appear here.'}
          </p>
        </Card>
      )}
      {(cursor || next) && (
        <PageControls
          className="library-pagination"
          aria-label="Analysis pages"
        >
          <Button
            variant="outline"
            disabled={!cursor}
            onClick={() => setPages((previous) => previous.slice(0, -1))}
          >
            Previous
          </Button>
          <span role="status">Page {pages.length + 1}</span>
          <Button
            variant="outline"
            disabled={!next}
            onClick={() => next && setPages((previous) => [...previous, next])}
          >
            Next
          </Button>
        </PageControls>
      )}
    </ContentPage>
  )
}

export function AnalysisProgress({ api, ownerId }: Props) {
  const { jobId = '' } = useParams()
  const client = useQueryClient()
  const statusHeading = useRef<HTMLHeadingElement>(null)
  const key = ['analysis', ownerId, 'job', jobId]
  const progress = useQuery({
    queryKey: key,
    queryFn: ({ signal }) => api.analysisJob(jobId, signal),
    retry: false,
    refetchInterval: ({ state }) =>
      state.data && active(state.data.state) && !missing(state.error)
        ? 1800
        : false,
    refetchOnWindowFocus: true,
  })
  const action = useMutation({
    mutationFn: (operation: 'cancel' | 'retry') =>
      api.changeAnalysis(jobId, operation),
    onMutate: async () => client.cancelQueries({ queryKey: key }),
    onSuccess: async (job) => {
      await client.cancelQueries({ queryKey: key })
      client.setQueryData(key, job)
      // The pressed button is replaced by the actions for the new state.
      statusHeading.current?.focus()
    },
    onSettled: () => {
      void client.invalidateQueries({ queryKey: key })
      void client.invalidateQueries({
        queryKey: ['analysis', ownerId, 'history'],
      })
    },
  })
  const job = progress.data
  const blocked =
    missing(progress.error) ||
    (progress.error instanceof ApiError && progress.error.status === 401)
  const running = job && active(job.state)
  const ready = job?.state === 'complete' || job?.state === 'partial'
  const sourceCount = job
    ? job.sourceIds.length + job.referenceVersionIds.length
    : 0
  const stageIndex = stages.findIndex((stage) => stage === job?.state)
  return (
    <ContentPage
      title="Analysis progress"
      description={
        !blocked && job
          ? job.documentTitle
          : 'Follow the work recorded by the local analyzer.'
      }
    >
      <Link to="/analysis" className="document-link">
        <ArrowLeft size={16} aria-hidden="true" /> Analysis history
      </Link>
      {job && !blocked && (
        <div className="analysis-actions analysis-page-actions">
          <Link
            className="analysis-text-link"
            to={`/analysis?documentId=${job.documentId}`}
          >
            History for this document
          </Link>
          <Link
            className="analysis-text-link"
            to={`/analysis/${job.jobId}/reanalyze`}
          >
            Review settings and run again
          </Link>
        </div>
      )}
      {progress.isPending ? (
        <p role="status">Loading analysis…</p>
      ) : blocked || !job ? (
        <Card className="document-card">
          <p role="alert">
            {missing(progress.error)
              ? 'This analysis is unavailable.'
              : 'Analysis progress could not be loaded.'}
          </p>
          {!missing(progress.error) && (
            <Button variant="outline" onClick={() => void progress.refetch()}>
              Retry progress check
            </Button>
          )}
        </Card>
      ) : (
        <Card className="document-card analysis-progress">
          <div className="analysis-heading">
            <div>
              <h2 ref={statusHeading} tabIndex={-1}>
                Job status
              </h2>
              <p>Version {job.versionNumber}</p>
            </div>
            <div role="status">
              <Badge variant={badgeVariant(job.state)}>
                {labels[job.state]}
              </Badge>
            </div>
          </div>
          {progress.isError && (
            <div className="analysis-notice">
              <p role="alert">
                Progress could not be refreshed. Showing the last recorded
                state.
              </p>
              <Button variant="outline" onClick={() => void progress.refetch()}>
                <RefreshCw size={15} aria-hidden="true" /> Refresh progress
              </Button>
            </div>
          )}
          <div className="analysis-meter">
            {job.connected ? (
              <p>{job.processedSources} sources processed</p>
            ) : (
              <>
                <label htmlFor="reference-progress">
                  {job.processedSources} of {sourceCount} references processed
                </label>
                <progress
                  id="reference-progress"
                  value={job.processedSources}
                  max={sourceCount}
                />
              </>
            )}
          </div>
          {(running || ready) && (
            <ol className="analysis-stages" aria-label="Analysis stages">
              {stages.map((stage, index) => (
                <li
                  key={stage}
                  aria-current={index === stageIndex ? 'step' : undefined}
                  data-progress={
                    ready || index < stageIndex
                      ? 'done'
                      : index === stageIndex
                        ? 'current'
                        : 'waiting'
                  }
                >
                  <span aria-hidden="true" />
                  {labels[stage]}
                  {(ready || index < stageIndex) && (
                    <span className="sr-only"> finished</span>
                  )}
                </li>
              ))}
            </ol>
          )}
          {job.reason && (
            <p>
              {explanations[job.reason] ??
                'The analysis encountered a problem.'}
              {job.state === 'queued' &&
                job.attempt > 0 &&
                ' Another attempt is queued.'}
            </p>
          )}
          {job.state === 'partial' && (
            <p>
              The saved report includes available evidence and records gaps in
              coverage.
            </p>
          )}
          {job.state === 'canceled' && (
            <p>You can retry this analysis using the saved selection.</p>
          )}
          {action.isError && (
            <p role="alert">
              {action.error instanceof ApiError && action.error.status === 409
                ? 'The analysis changed while the request was being sent. Review the refreshed status.'
                : 'The change could not be confirmed. Check the current status and try again.'}
            </p>
          )}
          <div className="analysis-actions">
            {ready && (
              <Link
                to={`/analysis/${jobId}/report`}
                className={buttonClasses()}
              >
                Open report <ArrowRight size={16} aria-hidden="true" />
              </Link>
            )}
            {running && (
              <Button
                variant="outline"
                disabled={action.isPending}
                onClick={() => action.mutate('cancel')}
              >
                {action.isPending ? 'Canceling…' : 'Cancel analysis'}
              </Button>
            )}
            {(job.state === 'failed' || job.state === 'canceled') && (
              <Button
                disabled={action.isPending}
                onClick={() => action.mutate('retry')}
              >
                {action.isPending ? 'Queuing…' : 'Retry analysis'}
              </Button>
            )}
            <Link
              to={`/documents/${job.documentId}/versions/${job.versionId}`}
              className="analysis-text-link"
            >
              View document
            </Link>
          </div>
        </Card>
      )}
    </ContentPage>
  )
}

const number = new Intl.NumberFormat()
const percent = new Intl.NumberFormat(undefined, {
  style: 'percent',
  maximumFractionDigits: 1,
})
function similarityText({ score }: ReportOverview) {
  return score.status === 'available' &&
    score.percentage !== null &&
    score.eligibleWords > 0
    ? percent.format(score.percentage / 100)
    : 'Unavailable'
}

function Metrics({
  report,
  filtered,
}: {
  report: ReportOverview
  filtered: boolean
}) {
  const { score } = report
  const available =
    score.status === 'available' &&
    score.percentage !== null &&
    score.eligibleWords > 0
  const exact = available ? score.exactWords / score.eligibleWords : 0
  const near = available ? score.nearExactWords / score.eligibleWords : 0
  return (
    <Card className="document-card report-similarity">
      <h2>Verified similarity</h2>
      <p className="report-score">{similarityText(report)}</p>
      {available ? (
        <>
          <p>
            {number.format(score.matchedWords)} of{' '}
            {number.format(score.eligibleWords)} eligible words matched.
          </p>
          <div className="report-bar" aria-hidden="true">
            <span
              className="report-exact"
              style={{ width: `${exact * 100}%` }}
            />
            <span className="report-near" style={{ width: `${near * 100}%` }} />
          </div>
        </>
      ) : (
        <p>
          {score.status === 'no-eligible-words'
            ? 'No words remain eligible'
            : 'No comparable source coverage is available'}{' '}
          under {filtered ? 'the current filters' : 'the saved settings'}.
        </p>
      )}
      <dl className="report-metrics">
        <div>
          <dt>Total words</dt>
          <dd>{number.format(score.totalWords)}</dd>
        </div>
        <div>
          <dt>Eligible words</dt>
          <dd>{number.format(score.eligibleWords)}</dd>
        </div>
        <div>
          <dt>Exact words</dt>
          <dd>{number.format(score.exactWords)}</dd>
        </div>
        <div>
          <dt>Near-exact words</dt>
          <dd>{number.format(score.nearExactWords)}</dd>
        </div>
      </dl>
      <p className="analysis-caption">
        Use these results to review the matching evidence in context.
      </p>
    </Card>
  )
}

function Coverage({
  report,
  filtered,
}: {
  report: ReportOverview
  filtered: boolean
}) {
  const { coverage, score } = report
  return (
    <Card className="document-card">
      <h2>Source coverage</h2>
      <dl className="report-metrics">
        <div>
          <dt>Selected</dt>
          <dd>{coverage.requestedSources}</dd>
        </div>
        <div>
          <dt>Compared</dt>
          <dd>{coverage.comparedSources}</dd>
        </div>
        <div>
          <dt>Fully compared</dt>
          <dd>{coverage.completeSources}</dd>
        </div>
        <div>
          <dt>Sources with matches</dt>
          <dd>{coverage.matchedSources}</dd>
        </div>
      </dl>
      <p>
        {score.comparableSources} of {coverage.requestedSources} selected
        references contributed comparable coverage under{' '}
        {filtered ? 'the current filters' : 'the saved settings'}.
      </p>
      {report.connected && <ConnectedCoverage coverage={report.connected} />}
      {report.status === 'partial' && (
        <div className="coverage-details">
          {(
            [
              ['Exact comparison', coverage.exact],
              ['Near-exact comparison', coverage.nearExact],
            ] as const
          ).map(([name, outcome]) => (
            <section key={name}>
              <h3>{name}</h3>
              <dl className="report-metrics">
                <div>
                  <dt>Complete</dt>
                  <dd>{outcome.complete}</dd>
                </div>
                <div>
                  <dt>Truncated</dt>
                  <dd>{outcome.truncated}</dd>
                </div>
                <div>
                  <dt>Input limit</dt>
                  <dd>{outcome.limited}</dd>
                </div>
                <div>
                  <dt>Unavailable</dt>
                  <dd>{outcome.unavailable}</dd>
                </div>
              </dl>
            </section>
          ))}
        </div>
      )}
    </Card>
  )
}

function ConnectedCoverage({
  coverage,
}: {
  coverage: NonNullable<ReportOverview['connected']>
}) {
  const retrieved = coverage.sources.filter(
    ({ status }) => status === 'retrieved',
  ).length
  const reused = coverage.sources.filter(
    ({ status }) => status === 'reused',
  ).length
  const metadataOnly = coverage.sources.filter(
    ({ status }) => status === 'metadata-only',
  ).length
  return (
    <section className="coverage-details">
      <h3>Connected discovery</h3>
      <p>
        {coverage.comparedSources} public sources compared. {retrieved}{' '}
        retrieved, {reused} reused, and {metadataOnly} metadata-only candidates.
      </p>
      <ul>
        {coverage.providers.map((result) => (
          <li key={result.provider}>
            {providerNames[result.provider]} ·{' '}
            {result.status.replaceAll('-', ' ')} · {result.candidates}{' '}
            candidates from {result.requests} requests
            {result.httpStatus && result.httpStatus >= 400
              ? ` (HTTP ${result.httpStatus})`
              : ''}
            {result.upstream?.resultEngines.length
              ? ` · Engines ${result.upstream.resultEngines.join(', ')}`
              : ''}
          </li>
        ))}
      </ul>
    </section>
  )
}

const reportFormats = {
  pdf: 'PDF',
  csv: 'CSV',
  json: 'JSON',
  html: 'HTML',
  print: 'print-friendly HTML',
} as const

function ReportDownload({
  api,
  jobId,
  filters,
  updating,
}: {
  api: ApiClient
  jobId: string
  filters: AnalysisFilters
  updating: boolean
}) {
  const [format, setFormat] = useState<ReportFormat>('pdf')
  const download = useMutation({
    mutationFn: (format: ReportFormat) =>
      api.exportReport(jobId, filters, format),
  })
  function save(file: Blob, format: ReportFormat) {
    const url = URL.createObjectURL(file)
    const link = document.createElement('a')
    link.href = url
    link.download = `textora-similarity-report${format === 'print' ? '-print.html' : `.${format}`}`
    document.body.append(link)
    link.click()
    link.remove()
    window.setTimeout(() => URL.revokeObjectURL(url), 1000)
  }

  return (
    <div className="analysis-actions">
      <div className="auth-field">
        <label htmlFor="report-export-format">Export format</label>
        <select
          id="report-export-format"
          value={format}
          onChange={(event) => setFormat(event.target.value as ReportFormat)}
          disabled={download.isPending}
        >
          {Object.entries(reportFormats).map(([value, name]) => (
            <option key={value} value={value}>
              {name}
            </option>
          ))}
        </select>
      </div>
      <Button
        variant="outline"
        disabled={updating || download.isPending}
        onClick={() => download.mutate(format, { onSuccess: save })}
      >
        <Download size={16} aria-hidden="true" />
        {download.isPending
          ? `Preparing ${reportFormats[format]}…`
          : `Download ${reportFormats[format]}`}
      </Button>
      <p role="status" className="sr-only">
        {download.isPending
          ? `Preparing ${reportFormats[format]}.`
          : download.isSuccess && 'The report file is ready.'}
      </p>
      {download.isError && (
        <p role="alert">The report could not be downloaded. Try again.</p>
      )}
    </div>
  )
}

function ReportWorkspace({
  api,
  ownerId,
  report,
}: Props & { report: ReportOverview }) {
  const { jobId, documentId, versionId } = report
  function verify(view: ReportView) {
    if (
      view.jobId !== jobId ||
      view.documentId !== documentId ||
      view.versionId !== versionId
    )
      throw new ApiError('INVALID_RESPONSE')
    return view
  }
  const saved = useQuery({
    queryKey: ['analysis', ownerId, 'view', jobId],
    queryFn: async ({ signal }) =>
      verify(await api.reportView(jobId, undefined, signal)),
    retry: false,
  })
  const [applied, setApplied] = useState<ReportView | null>(null)
  const applying = useRef(false)
  const update = useMutation({
    mutationFn: async (filters: AnalysisFilters) =>
      verify(await api.reportView(jobId, filters)),
    onSuccess: setApplied,
    onSettled: () => {
      applying.current = false
    },
  })
  const current = applied ?? saved.data
  const sources =
    current?.sources.map((source, index) => ({
      ...source,
      title: source.provenance?.title || `Source ${index + 1}`,
    })) ?? []
  const visibleReport = applied
    ? {
        ...report,
        score: applied.score,
        coverage: {
          ...report.coverage,
          matchedSources: applied.sources.filter(
            ({ matchedWords }) => (matchedWords ?? 0) > 0,
          ).length,
        },
      }
    : report
  return (
    <>
      <Metrics report={visibleReport} filtered={applied !== null} />
      {current ? (
        <>
          <ReportDownload
            api={api}
            jobId={jobId}
            filters={current.filters}
            updating={update.isPending}
          />
          <ReportSharing
            api={api}
            ownerId={ownerId}
            jobId={jobId}
            filters={current.filters}
            updating={update.isPending}
          />
          <ReportFilters
            saved={report.settings}
            sources={sources}
            busy={update.isPending}
            failed={update.isError}
            applied={applied !== null}
            similarity={similarityText(visibleReport)}
            onApply={(filters) => {
              if (applying.current) return
              applying.current = true
              update.mutate(filters)
            }}
            onReset={() => {
              update.reset()
              setApplied(null)
            }}
          />
          <ReportReader
            key={applied ? JSON.stringify(applied.filters) : 'saved'}
            api={api}
            ownerId={ownerId}
            jobId={jobId}
            documentId={documentId}
            versionId={versionId}
            sources={sources}
            excludedRanges={current.excludedRanges}
          />
        </>
      ) : (
        <Card className="document-card">
          <h2>Sources and submitted text</h2>
          {saved.isPending ? (
            <p role="status">Loading submitted text and highlights…</p>
          ) : (
            <>
              <p role="alert">The document reader could not be loaded.</p>
              <Button
                variant="outline"
                disabled={saved.isFetching}
                onClick={() => void saved.refetch()}
              >
                Retry reader
              </Button>
            </>
          )}
        </Card>
      )}
      <Coverage report={visibleReport} filtered={applied !== null} />
      {report.semanticAvailable && (
        <SemanticCandidates key={jobId} api={api} jobId={jobId} />
      )}
    </>
  )
}

export function AnalysisReport({ api, ownerId }: Props) {
  const { jobId = '' } = useParams()
  const overview = useQuery({
    queryKey: ['analysis', ownerId, 'report', jobId],
    queryFn: ({ signal }) => api.reportOverview(jobId, signal),
    retry: false,
  })
  const report = overview.isSuccess ? overview.data : undefined
  const waiting =
    overview.error instanceof ApiError && overview.error.status === 409
  return (
    <ContentPage
      title="Similarity report"
      description={
        report?.documentTitle ??
        'Review the saved similarity results for this analysis.'
      }
    >
      <Link to={`/analysis/${jobId}`} className="document-link">
        <ArrowLeft size={16} aria-hidden="true" /> Analysis progress
      </Link>
      {report && (
        <div className="analysis-actions analysis-page-actions">
          <Link
            className="analysis-text-link"
            to={`/analysis/${jobId}/reanalyze`}
          >
            Review settings and run again
          </Link>
        </div>
      )}
      {overview.isPending ? (
        <p role="status">Loading report…</p>
      ) : !report ? (
        <Card className="document-card">
          <p role="alert">
            {waiting
              ? 'A report is available after the analysis finishes.'
              : missing(overview.error)
                ? 'This report is unavailable.'
                : 'The report could not be loaded.'}
          </p>
          {!missing(overview.error) && (
            <Button variant="outline" onClick={() => void overview.refetch()}>
              Retry report
            </Button>
          )}
        </Card>
      ) : (
        <div className="analysis-stack">
          <div className="analysis-heading report-header">
            <p>
              <time dateTime={report.createdAt}>
                {documentDate.format(new Date(report.createdAt))}
              </time>{' '}
              · Version {report.versionNumber}
            </p>
            <Badge variant={badgeVariant(report.status)}>
              {labels[report.status]}
            </Badge>
          </div>
          {report.status === 'partial' && (
            <p className="analysis-notice">
              Some comparisons were limited or unavailable. The score reflects
              saved evidence.
            </p>
          )}
          <ReportWorkspace
            key={jobId}
            api={api}
            ownerId={ownerId}
            report={report}
          />
        </div>
      )}
    </ContentPage>
  )
}
