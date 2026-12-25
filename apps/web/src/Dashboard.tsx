import { useId } from 'react'
import { useQuery } from '@tanstack/react-query'
import { ArrowRight, Files, ListChecks, Plus } from 'lucide-react'
import { Link } from 'react-router'
import { Badge, Button, Card, buttonClasses } from '@textora/ui'
import { ApiError, type ApiClient } from './api'
import { ContentPage } from './AppShell'
import { documentDate } from './DocumentLibrary'

const number = new Intl.NumberFormat()
const percentage = new Intl.NumberFormat(undefined, {
  maximumFractionDigits: 1,
})
const activityTime = new Intl.DateTimeFormat(undefined, {
  dateStyle: 'medium',
  timeStyle: 'short',
})
const countLabels = [
  ['documents', 'Documents'],
  ['analyses', 'Analyses'],
  ['activeAnalyses', 'Active analyses'],
  ['reports', 'Saved reports'],
] as const
const activityLabels = {
  'document-added': 'Document added',
  'analysis-queued': 'Analysis queued',
  'report-saved': 'Report saved',
}

export function Dashboard({
  api,
  ownerId,
}: {
  api: ApiClient
  ownerId: string
}) {
  const reportsTitle = useId()
  const activityTitle = useId()
  const summary = useQuery({
    queryKey: ['dashboard', ownerId],
    queryFn: async ({ signal }) => {
      const result = await api.dashboard(signal)
      if (result.ownerId !== ownerId) throw new ApiError('INVALID_RESPONSE')
      return result
    },
    retry: false,
  })
  const data = summary.isError ? undefined : summary.data

  return (
    <ContentPage title="Dashboard" className="dashboard">
      <div className="dashboard-actions">
        <Link to="/documents/new" className={buttonClasses()}>
          <Plus size={17} aria-hidden="true" /> Add document
        </Link>
        {!!data?.counts.documents && (
          <Link to="/analysis/new" className={buttonClasses('outline')}>
            <ListChecks size={17} aria-hidden="true" /> New analysis
          </Link>
        )}
      </div>
      {summary.isPending && <p role="status">Loading workspace activity…</p>}
      {summary.isError && (
        <Card className="document-card">
          <p role="alert">The dashboard could not be loaded.</p>
          <Button
            variant="outline"
            disabled={summary.isFetching}
            onClick={() => void summary.refetch()}
          >
            Retry dashboard
          </Button>
        </Card>
      )}
      {data && (
        <>
          <dl className="dashboard-counts" aria-label="Workspace counts">
            {countLabels.map(([key, label]) => (
              <Card key={key} className="dashboard-count">
                <dt>{label}</dt>
                <dd>{number.format(data.counts[key])}</dd>
              </Card>
            ))}
          </dl>
          <div className="dashboard-panels">
            <Card className="dashboard-panel">
              <section aria-labelledby={reportsTitle}>
                <header>
                  <h2 id={reportsTitle}>Recent reports</h2>
                  <Link className="analysis-text-link" to="/analysis">
                    All analyses
                  </Link>
                </header>
                {data.reports.length ? (
                  <ul
                    className="dashboard-list"
                    aria-label="Saved report summaries"
                  >
                    {data.reports.map((report) => (
                      <li key={report.jobId}>
                        <Link
                          className="dashboard-row"
                          to={`/analysis/${report.jobId}/report`}
                        >
                          <span className="dashboard-row-copy">
                            <strong>{report.title}</strong>
                            <span>
                              <time dateTime={report.createdAt}>
                                {documentDate.format(
                                  new Date(report.createdAt),
                                )}
                              </time>{' '}
                              · Version {report.versionNumber}
                            </span>
                            <span>
                              {report.similarityPercentage === null
                                ? 'Similarity unavailable'
                                : `${percentage.format(report.similarityPercentage)}% similarity`}
                            </span>
                            {report.coverage && (
                              <span>
                                {report.coverage.comparedSources} of{' '}
                                {report.coverage.requestedSources} sources
                                compared
                              </span>
                            )}
                          </span>
                          <Badge
                            variant={
                              report.status === 'complete'
                                ? 'success'
                                : 'neutral'
                            }
                          >
                            {report.status === 'complete'
                              ? 'Complete'
                              : 'Partial'}
                          </Badge>
                        </Link>
                      </li>
                    ))}
                  </ul>
                ) : (
                  <p className="dashboard-empty">
                    Saved reports will appear after you run an analysis.
                  </p>
                )}
              </section>
            </Card>
            <Card className="dashboard-panel">
              <section aria-labelledby={activityTitle}>
                <header>
                  <h2 id={activityTitle}>Recent activity</h2>
                  <Link className="analysis-text-link" to="/documents">
                    Library
                  </Link>
                </header>
                {data.activity.length ? (
                  <ul
                    className="dashboard-list"
                    aria-label="Workspace activity"
                  >
                    {data.activity.map(({ kind, id, title, at }) => (
                      <li key={`${kind}-${id}`}>
                        <Link
                          className="dashboard-row"
                          to={
                            kind === 'document-added'
                              ? `/documents/${id}`
                              : `/analysis/${id}${kind === 'report-saved' ? '/report' : ''}`
                          }
                        >
                          {kind === 'document-added' ? (
                            <Files size={18} aria-hidden="true" />
                          ) : (
                            <ListChecks size={18} aria-hidden="true" />
                          )}
                          <span className="dashboard-row-copy">
                            <strong>{title}</strong>
                            <span>
                              {activityLabels[kind]} ·{' '}
                              <time dateTime={at}>
                                {activityTime.format(new Date(at))}
                              </time>
                            </span>
                          </span>
                          <ArrowRight
                            className="dashboard-arrow"
                            size={16}
                            aria-hidden="true"
                          />
                        </Link>
                      </li>
                    ))}
                  </ul>
                ) : (
                  <p className="dashboard-empty">
                    Add a document to start your workspace activity.
                  </p>
                )}
              </section>
            </Card>
          </div>
        </>
      )}
    </ContentPage>
  )
}
