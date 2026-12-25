import { useQuery } from '@tanstack/react-query'
import { Badge, Button, Card } from '@textora/ui'
import { useId, type ReactNode } from 'react'
import { ApiError, type ApiClient } from './api'
import { ContentPage } from './AppShell'
import { documentSize } from './DocumentLibrary'

const date = new Intl.DateTimeFormat(undefined, {
  dateStyle: 'medium',
  timeStyle: 'short',
})
const number = new Intl.NumberFormat()
const statuses = {
  ready: 'Ready',
  online: 'Online',
  complete: 'Complete',
  partial: 'Partial outcome',
  incomplete: 'Incomplete',
  unresolved: 'Unresolved',
  limited: 'Rate limited',
  'timed-out': 'Timed out',
  unavailable: 'Unavailable',
  'not-configured': 'Not configured',
  unknown: 'Unknown',
  stale: 'Stale',
  unobserved: 'No observation yet',
  disabled: 'Disabled',
} as const
const services = {
  api: 'API',
  postgresql: 'PostgreSQL',
  analyzer: 'Analysis service',
  storage: 'Private storage',
  redis: 'Redis from worker',
} as const
const providers = {
  crossref: 'Crossref',
  openalex: 'OpenAlex',
  'europe-pmc': 'Europe PMC',
  searxng: 'SearXNG',
} as const

function Status({ state }: { state: keyof typeof statuses }) {
  const success = ['ready', 'online', 'complete'].includes(state)
  const failed = ['unavailable', 'stale', 'timed-out', 'incomplete'].includes(
    state,
  )
  return (
    <Badge variant={success ? 'success' : failed ? 'error' : 'neutral'}>
      {statuses[state]}
    </Badge>
  )
}

function Timestamp({ value }: { value: string }) {
  return <time dateTime={value}>{date.format(new Date(value))}</time>
}

function HealthPanel({
  title,
  children,
}: {
  title: string
  children: ReactNode
}) {
  const heading = useId()
  return (
    <Card className="dashboard-panel">
      <section aria-labelledby={heading}>
        <header>
          <h2 id={heading}>{title}</h2>
        </header>
        {children}
      </section>
    </Card>
  )
}

export function AdminHealth({
  api,
  accountId,
  onAccessChanged,
}: {
  api: ApiClient
  accountId: string
  onAccessChanged: () => void
}) {
  const health = useQuery({
    queryKey: ['administration-health', accountId],
    queryFn: async ({ signal }) => {
      try {
        return await api.administrationHealth(signal)
      } catch (error) {
        if (
          !signal.aborted &&
          error instanceof ApiError &&
          (error.status === 401 || error.status === 403)
        )
          onAccessChanged()
        throw error
      }
    },
    retry: false,
    gcTime: 0,
    refetchInterval: 60_000,
  })
  const data = !health.isError && health.data
  return (
    <ContentPage title="Administration health" className="dashboard">
      <div className="dashboard-actions">
        <Button
          variant="outline"
          disabled={health.isFetching}
          onClick={() => void health.refetch()}
        >
          {health.isFetching ? 'Checking health…' : 'Refresh health'}
        </Button>
      </div>
      {health.isPending && <p role="status">Loading operational health…</p>}
      {health.isError && (
        <p role="alert">
          {health.error instanceof ApiError &&
          [401, 403].includes(health.error.status ?? 0)
            ? 'Administrator access is required.'
            : 'Operational health could not be loaded.'}
        </p>
      )}
      {data && (
        <div className="dashboard-panels">
          <p className="admin-health-timestamp">
            Checked <Timestamp value={data.observedAt} />
          </p>
          <HealthPanel title="Services">
            <dl className="admin-health-list">
              {Object.entries(services).map(([key, label]) => (
                <div key={key}>
                  <dt>{label}</dt>
                  <dd>
                    <Status
                      state={data.services[key as keyof typeof services]}
                    />
                  </dd>
                </div>
              ))}
            </dl>
          </HealthPanel>
          <HealthPanel title="Analysis worker">
            <dl className="admin-health-list">
              <div>
                <dt>Worker heartbeat</dt>
                <dd>
                  <Status state={data.worker.status} />
                </dd>
              </div>
              <div>
                <dt>Last heartbeat</dt>
                <dd>
                  {data.worker.observedAt ? (
                    <Timestamp value={data.worker.observedAt} />
                  ) : (
                    'Unknown'
                  )}
                </dd>
              </div>
              <div>
                <dt>Dispatch loop</dt>
                <dd>
                  <Status state={data.worker.dispatch} />
                </dd>
              </div>
            </dl>
          </HealthPanel>
          <HealthPanel title="Analysis backlog">
            <dl className="admin-health-list">
              {(
                [
                  ['Queued', data.backlog.queued],
                  ['Ready to dispatch', data.backlog.readyToDispatch],
                  ['Processing', data.backlog.running],
                  ['Expired processing leases', data.backlog.expiredLeases],
                  ['Complete', data.backlog.complete],
                  ['Partial', data.backlog.partial],
                  ['Failed', data.backlog.failed],
                  ['Canceled', data.backlog.canceled],
                ] as const
              ).map(([label, count]) => (
                <div key={label}>
                  <dt>{label}</dt>
                  <dd>{number.format(count)}</dd>
                </div>
              ))}
              <div>
                <dt>Oldest queued analysis</dt>
                <dd>
                  {data.backlog.oldestQueuedAt ? (
                    <Timestamp value={data.backlog.oldestQueuedAt} />
                  ) : (
                    'None'
                  )}
                </dd>
              </div>
            </dl>
          </HealthPanel>
          <HealthPanel title="Discovery providers">
            <dl className="admin-health-list">
              {data.providers.map(
                ({ provider, enabled, status, observedAt }) => (
                  <div key={provider}>
                    <dt>{providers[provider]}</dt>
                    <dd>
                      <Status
                        state={enabled ? (status ?? 'unobserved') : 'disabled'}
                      />
                      {observedAt && <Timestamp value={observedAt} />}
                    </dd>
                  </div>
                ),
              )}
            </dl>
          </HealthPanel>
          <HealthPanel title="Accounts">
            <dl className="admin-health-list">
              <div>
                <dt>Active accounts</dt>
                <dd>{number.format(data.accounts.active)}</dd>
              </div>
              <div>
                <dt>Administrators</dt>
                <dd>{number.format(data.accounts.administrators)}</dd>
              </div>
              <div>
                <dt>Pending deletion</dt>
                <dd>{number.format(data.accounts.pendingDeletion)}</dd>
              </div>
            </dl>
          </HealthPanel>
          <HealthPanel title="Storage and cleanup">
            <dl className="admin-health-list">
              <div>
                <dt>Stored documents</dt>
                <dd>{number.format(data.stored.documents)}</dd>
              </div>
              <div>
                <dt>Original file storage</dt>
                <dd>{documentSize(data.stored.documentBytes)}</dd>
              </div>
              <div>
                <dt>Private sources</dt>
                <dd>{number.format(data.stored.sources)}</dd>
              </div>
              <div>
                <dt>Last cleanup</dt>
                <dd>
                  <Status
                    state={
                      data.maintenance.complete === null
                        ? 'unobserved'
                        : data.maintenance.complete
                          ? 'complete'
                          : 'incomplete'
                    }
                  />
                  {data.maintenance.lastRunAt && (
                    <Timestamp value={data.maintenance.lastRunAt} />
                  )}
                </dd>
              </div>
              {data.maintenance.complete === false && (
                <div>
                  <dt>Last successful cleanup</dt>
                  <dd>
                    {data.maintenance.lastCompleteAt ? (
                      <Timestamp value={data.maintenance.lastCompleteAt} />
                    ) : (
                      'None'
                    )}
                  </dd>
                </div>
              )}
              <div>
                <dt>Files without a record</dt>
                <dd>
                  {data.maintenance.unknownFiles === null
                    ? 'Unknown'
                    : number.format(data.maintenance.unknownFiles)}
                </dd>
              </div>
            </dl>
          </HealthPanel>
          <HealthPanel title="Administrator access audit">
            {data.audit.length ? (
              <ul className="admin-health-list">
                {data.audit.map(({ action, createdAt }, index) => (
                  <li key={`${createdAt}-${index}`}>
                    <span>
                      {action === 'GRANTED'
                        ? 'Administrator access granted'
                        : 'Administrator access revoked'}
                    </span>
                    <Timestamp value={createdAt} />
                  </li>
                ))}
              </ul>
            ) : (
              <p>No administrator access changes recorded.</p>
            )}
          </HealthPanel>
        </div>
      )}
    </ContentPage>
  )
}
