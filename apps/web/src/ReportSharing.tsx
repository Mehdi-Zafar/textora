import { useEffect, useRef, useState } from 'react'
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { Button, Card } from '@textora/ui'
import { useLocation } from 'react-router'
import type { AnalysisFilters } from './analysis-api'
import { ApiError, type ApiClient } from './api'
import { ContentPage } from './AppShell'
import type { SharedReport } from './share-api'

const date = new Intl.DateTimeFormat(undefined, {
  dateStyle: 'medium',
  timeStyle: 'short',
})

export function ReportSharing({
  api,
  ownerId,
  jobId,
  filters,
  updating,
}: {
  api: ApiClient
  ownerId: string
  jobId: string
  filters: AnalysisFilters
  updating: boolean
}) {
  const client = useQueryClient()
  const linksHeading = useRef<HTMLHeadingElement>(null)
  const [open, setOpen] = useState(false)
  const [hours, setHours] = useState(24)
  const [link, setLink] = useState<{ id: string; url: string } | null>(null)
  const queryKey = ['analysis', ownerId, 'shares', jobId]
  const shares = useQuery({
    queryKey,
    queryFn: ({ signal }) => api.reportShares(jobId, signal),
    enabled: open,
    retry: false,
  })
  const create = useMutation({
    gcTime: 0,
    mutationFn: () => api.createReportShare(jobId, filters, hours),
    onSuccess: ({ share, token }) => {
      setLink({
        id: share.id,
        url: new URL(`/shared-report#${token}`, window.location.origin).href,
      })
      void client.invalidateQueries({ queryKey })
    },
  })
  const revoke = useMutation({
    mutationFn: (shareId: string) => api.revokeReportShare(jobId, shareId),
    onSuccess: (_result, shareId) => {
      setLink((current) => (current?.id === shareId ? null : current))
      linksHeading.current?.focus()
      void client.invalidateQueries({ queryKey })
    },
  })
  const busy = updating || create.isPending || revoke.isPending
  return (
    <details
      className="document-card"
      onToggle={(event) => {
        setOpen(event.currentTarget.open)
        if (!event.currentTarget.open) setLink(null)
      }}
    >
      <summary>Share report summary</summary>
      {open && (
        <div className="auth-form">
          <p>
            Anyone with the link can see the score, applied filters, and
            coverage until it expires. Document text, titles, and sources stay
            private.
          </p>
          <div className="auth-field">
            <label htmlFor="share-duration">Link expires after</label>
            <select
              id="share-duration"
              value={hours}
              onChange={(event) => setHours(Number(event.target.value))}
            >
              <option value={1}>1 hour</option>
              <option value={24}>24 hours</option>
              <option value={168}>7 days</option>
            </select>
          </div>
          <Button type="button" disabled={busy} onClick={() => create.mutate()}>
            {create.isPending ? 'Creating link…' : 'Create private link'}
          </Button>
          {create.isError && (
            <p role="alert">
              {create.error instanceof ApiError && create.error.status === 429
                ? 'Revoke a link before creating another. A report can have up to 10 active links.'
                : 'The link could not be created. Try again.'}
            </p>
          )}
          {link && (
            <div className="auth-field">
              <label htmlFor="created-share-link">Private link</label>
              <input
                id="created-share-link"
                readOnly
                value={link.url}
                onFocus={(event) => event.target.select()}
              />
              <p role="status">Copy this link now. Textora displays it once.</p>
            </div>
          )}
          <h3 ref={linksHeading} tabIndex={-1}>
            Active links
          </h3>
          {shares.isPending && <p role="status">Loading links…</p>}
          {shares.isError && (
            <Button variant="outline" onClick={() => void shares.refetch()}>
              Retry loading links
            </Button>
          )}
          {shares.data?.shares.length === 0 && <p>No active links.</p>}
          {shares.data?.shares.length ? (
            <ul className="report-list">
              {shares.data.shares.map((share) => (
                <li key={share.id}>
                  <p>
                    Created {date.format(new Date(share.createdAt))} · Expires{' '}
                    {date.format(new Date(share.expiresAt))}
                  </p>
                  <Button
                    type="button"
                    variant="outline"
                    disabled={busy}
                    aria-label={`Revoke link created ${date.format(new Date(share.createdAt))}`}
                    onClick={() => revoke.mutate(share.id)}
                  >
                    Revoke link
                  </Button>
                </li>
              ))}
            </ul>
          ) : null}
          {revoke.isError && (
            <p role="alert">
              The link could not be revoked. Refresh the list and try again.
            </p>
          )}
          {revoke.isSuccess && <p role="status">Link revoked.</p>}
        </div>
      )}
    </details>
  )
}

function SharedSummary({ api, token }: { api: ApiClient; token: string }) {
  const [result, setResult] = useState<
    SharedReport | 'missing' | 'failed' | null
  >(null)
  useEffect(() => {
    const controller = new AbortController()
    let expiry: number | undefined
    let requestInFlight = false
    function refresh() {
      if (requestInFlight) return
      requestInFlight = true
      void api
        .openReportShare(token, controller.signal)
        .then((next) => {
          if (controller.signal.aborted) return
          window.clearTimeout(expiry)
          const remaining = Date.parse(next.expiresAt) - Date.now()
          setResult(remaining > 0 ? next : 'missing')
          if (remaining > 0)
            expiry = window.setTimeout(() => setResult('missing'), remaining)
        })
        .catch((error: unknown) => {
          if (controller.signal.aborted) return
          setResult(
            error instanceof ApiError && error.status === 404
              ? 'missing'
              : 'failed',
          )
        })
        .finally(() => {
          requestInFlight = false
        })
    }
    refresh()
    const poll = window.setInterval(refresh, 60_000)
    window.addEventListener('focus', refresh)
    return () => {
      controller.abort()
      window.removeEventListener('focus', refresh)
      window.clearTimeout(expiry)
      window.clearInterval(poll)
    }
  }, [api, token])
  if (!result) return <p role="status">Checking the link…</p>
  if (result === 'missing')
    return <p role="status">This report link is unavailable.</p>
  if (result === 'failed')
    return (
      <p role="alert">
        The report link could not be checked. Reload the page to retry.
      </p>
    )
  const { score, coverage, filters, status, createdAt } = result.summary
  return (
    <Card className="document-card">
      <h2>Verified similarity</h2>
      <p>
        {score.percentage === null
          ? 'Unavailable'
          : `${new Intl.NumberFormat(undefined, { maximumFractionDigits: 1 }).format(score.percentage)}%`}
      </p>
      <p>
        {score.matchedWords} of {score.eligibleWords} eligible words matched.
      </p>
      <p>
        {score.exactWords} exact · {score.nearExactWords} near-exact
      </p>
      <h2>Searched coverage</h2>
      <p>
        {status === 'PARTIAL' ? 'Partial analysis' : 'Complete analysis'} ·{' '}
        {coverage.comparedSources} of {coverage.requestedSources} sources
        compared, {coverage.completeSources} fully compared.
      </p>
      <h2>Applied filters</h2>
      <ul>
        <li>Match types {filters.matchTypes.join(', ') || 'None'}</li>
        <li>Minimum match length {filters.minimumMatchWords} words</li>
        <li>
          Quotations {filters.excludeQuotations ? 'excluded' : 'included'}
        </li>
        <li>
          Bibliography {filters.excludeBibliography ? 'excluded' : 'included'}
        </li>
        <li>Sources excluded {filters.excludedSources}</li>
      </ul>
      <p>
        Saved {date.format(new Date(createdAt))} · Link expires{' '}
        {date.format(new Date(result.expiresAt))}
      </p>
    </Card>
  )
}

export function SharedReportPage({ api }: { api: ApiClient }) {
  const token = useLocation().hash.slice(1)
  return (
    <ContentPage title="Shared similarity report">
      {/^[A-Za-z0-9_-]{43}$/u.test(token) ? (
        <SharedSummary key={token} api={api} token={token} />
      ) : (
        <p role="status">This report link is unavailable.</p>
      )}
    </ContentPage>
  )
}
