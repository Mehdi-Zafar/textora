import { useState } from 'react'
import { Button, Card, PageControls } from '@textora/ui'
import { keepPreviousData, useMutation, useQuery } from '@tanstack/react-query'
import { ApiError } from './api'
import type { ReportReviewProps } from './report-view-api'

function ReferenceEvidence({
  api,
  ownerId,
  jobId,
  versionId,
  index,
}: ReportReviewProps & { index: number }) {
  const verify = async (doi?: string, signal?: AbortSignal) => {
    const data = await api.referenceVerification(jobId, index, doi, signal)
    if (
      data.jobId !== jobId ||
      data.versionId !== versionId ||
      data.referenceIndex !== index ||
      (doi && data.doi !== doi)
    )
      throw new ApiError('INVALID_RESPONSE')
    return data
  }
  const lookup = useQuery({
    queryKey: ['analysis', ownerId, jobId, 'reference', index],
    queryFn: ({ signal }) => verify(undefined, signal),
    retry: false,
  })
  const check = useMutation({
    mutationFn: (doi: string) => verify(doi),
    gcTime: 0,
  })
  const data = check.data ?? lookup.data
  if (lookup.isPending)
    return <p role="status">Loading reference verification…</p>
  if (!data)
    return (
      <>
        <p role="alert">Reference verification could not be loaded.</p>
        <Button
          variant="outline"
          disabled={lookup.isFetching}
          onClick={() => void lookup.refetch()}
        >
          Retry verification details
        </Button>
      </>
    )
  const { result, doi, providerEnabled } = data
  const labels = {
    'not-checked': 'Not checked',
    verified: 'Verified',
    mismatch: 'Metadata mismatch',
    unresolved: 'Unresolved',
    unavailable: 'Unavailable',
  }
  const reasons: Record<string, string> = {
    'no-doi': 'This entry has no supported DOI.',
    'ambiguous-doi': 'This entry contains multiple DOIs.',
    'entry-limit': 'This entry exceeds the verification length limit.',
    'doi-not-found': 'Crossref did not find this DOI.',
    'incomplete-metadata': 'Some title or author fields could not be compared.',
    disabled: 'Crossref verification is disabled.',
    limited: 'Crossref is temporarily rate limited.',
    'timed-out': 'Crossref did not respond in time.',
  }
  return (
    <div className="analysis-stack">
      <p role="status">
        {labels[result.status]}
        {result.reason &&
          ` · ${reasons[result.reason] ?? 'Crossref could not complete the lookup.'}`}
      </p>
      {doi && (
        <p>
          DOI <code>{doi}</code>
        </p>
      )}
      {result.evidence ? (
        <dl>
          {result.title && (
            <>
              <dt>Title comparison</dt>
              <dd>
                {result.title.status}. Crossref:{' '}
                {result.title.provider ?? 'Unavailable'}
              </dd>
            </>
          )}
          {result.authors && (
            <>
              <dt>Author comparison</dt>
              <dd>
                {result.authors.status}. Crossref:{' '}
                {result.evidence.authors.join(', ') || 'Unavailable'}
              </dd>
            </>
          )}
          <dt>Provider evidence</dt>
          <dd>
            <a
              className="analysis-text-link"
              href={result.evidence.metadataUrl}
              target="_blank"
              rel="noreferrer"
            >
              Crossref record (opens in a new tab)
            </a>{' '}
            ·{' '}
            <time dateTime={result.evidence.observedAt}>
              {result.evidence.observedAt.slice(0, 10)}
            </time>
          </dd>
        </dl>
      ) : (
        providerEnabled &&
        doi && (
          <div className="analysis-stack">
            <p>Send this DOI to Crossref to check its title and authors.</p>
            <Button
              variant="outline"
              disabled={check.isPending}
              onClick={() => check.mutate(doi)}
            >
              {check.isPending ? 'Checking Crossref…' : 'Send DOI to Crossref'}
            </Button>
          </div>
        )
      )}
      {check.isError && (
        <p role="alert">The verification request failed. You can try again.</p>
      )}
    </div>
  )
}

function pageRange(name: string, indexes: number[], total: number) {
  return indexes.length
    ? `${name} ${indexes[0]! + 1}–${indexes.at(-1)! + 1} of ${total}`
    : `No ${name.toLowerCase()} on this page`
}

function CitationFindings(props: ReportReviewProps) {
  const { api, ownerId, jobId, documentId, versionId, text, onLocate } = props
  const [citationOffset, setCitationOffset] = useState(0)
  const [referenceOffset, setReferenceOffset] = useState(0)
  const [checking, setChecking] = useState<number | null>(null)
  const query = useQuery({
    queryKey: [
      'analysis',
      ownerId,
      jobId,
      'citation-links',
      citationOffset,
      referenceOffset,
    ],
    queryFn: async ({ signal }) => {
      const data = await api.citationLinks(
        jobId,
        citationOffset,
        referenceOffset,
        signal,
      )
      if (
        data.jobId !== jobId ||
        data.versionId !== versionId ||
        data.documentId !== documentId
      )
        throw new ApiError('INVALID_RESPONSE')
      return data
    },
    // Keep the controls in place while another page loads.
    placeholderData: keepPreviousData,
    retry: false,
  })
  if (query.isPending) return <p role="status">Loading citation findings…</p>
  if (query.isError)
    return (
      <>
        <p role="alert">Citation findings could not be loaded.</p>
        <Button
          variant="outline"
          disabled={query.isFetching}
          onClick={() => void query.refetch()}
        >
          Retry citation findings
        </Button>
      </>
    )
  const data = query.data
  if (data.status === 'unavailable')
    return <p>Citation findings are unavailable for this saved version.</p>
  const citations = data.citationCounts
  const references = data.referenceCounts
  const loading = query.isPlaceholderData
  return (
    <div className="analysis-stack">
      {data.truncated && (
        <p role="status">
          Some citations or references exceeded the extraction limits.
        </p>
      )}
      {!data.bibliographySection && (
        <p>No bibliography section was detected.</p>
      )}
      <h3>In-text citations</h3>
      {data.citationCount ? (
        <>
          {citations && (
            <p>
              {data.citationCount} detected · {citations.linked} linked ·{' '}
              {citations.missing} missing · {citations.ambiguous} ambiguous ·{' '}
              {citations.partial} partial · {citations.unresolved} unresolved
            </p>
          )}
          <ul className="report-review-list">
            {data.citations.map((citation) => {
              const label = `Citation ${citation.citationIndex + 1}`
              const candidates = new Map(
                citation.targets.flatMap(({ candidates }) =>
                  candidates.map(
                    (candidate) =>
                      [candidate.referenceIndex, candidate.range] as const,
                  ),
                ),
              )
              const missing = citation.targets.flatMap(({ unmatchedNumbers }) =>
                unmatchedNumbers.map(({ first, last }) =>
                  first === last ? `${first}` : `${first}–${last}`,
                ),
              )
              return (
                <li key={citation.citationIndex}>
                  <p>
                    <strong>{label}</strong> · {citation.status}
                    {text &&
                      ` · ${text.slice(citation.range[0], Math.min(citation.range[1], citation.range[0] + 120))}`}
                  </p>
                  <Button
                    variant="outline"
                    disabled={!text}
                    onClick={() => onLocate({ range: citation.range, label })}
                  >
                    Locate {label.toLowerCase()}
                  </Button>
                  {missing.length > 0 && (
                    <p>Unmatched numbers {missing.join(', ')}</p>
                  )}
                  {candidates.size > 0 && (
                    <details>
                      <summary>Reference candidates</summary>
                      <ul className="report-review-list">
                        {[...candidates].map(([index, range]) => (
                          <li key={index}>
                            <Button
                              variant="outline"
                              disabled={!text}
                              onClick={() =>
                                onLocate({
                                  range,
                                  label: `Reference ${index + 1}`,
                                })
                              }
                            >
                              Locate reference {index + 1}
                            </Button>
                          </li>
                        ))}
                      </ul>
                    </details>
                  )}
                  {citation.targets.some(
                    ({ detailsTruncated }) => detailsTruncated,
                  ) && <p>Some candidate details were omitted.</p>}
                </li>
              )
            })}
          </ul>
          <PageControls
            className="analysis-actions"
            aria-label="Citation pages"
          >
            <Button
              variant="outline"
              disabled={loading || citationOffset === 0}
              onClick={() =>
                setCitationOffset(Math.max(0, citationOffset - 25))
              }
            >
              Previous citations
            </Button>
            <Button
              variant="outline"
              disabled={loading || data.nextCitationOffset === null}
              onClick={() =>
                setCitationOffset(data.nextCitationOffset ?? citationOffset)
              }
            >
              Next citations
            </Button>
            <p role="status">
              {pageRange(
                'Citations',
                data.citations.map((item) => item.citationIndex),
                data.citationCount,
              )}
            </p>
          </PageControls>
        </>
      ) : (
        <p>No in-text citations were detected.</p>
      )}
      <h3>Bibliography entries</h3>
      {data.referenceCount ? (
        <>
          {references && (
            <p>
              {data.referenceCount} detected · {references.linked} linked ·{' '}
              {references.ambiguous} ambiguous · {references.unused} unused ·{' '}
              {references.unresolved} unresolved · {references.unparsed}{' '}
              unparsed · {references.duplicateEntries} duplicate keys
            </p>
          )}
          <ul className="report-review-list">
            {data.references.map((reference) => {
              const index = reference.referenceIndex
              const label = `Reference ${index + 1}`
              return (
                <li key={index}>
                  <p>
                    <strong>{label}</strong> · {reference.status}
                    {reference.duplicateKey && ' · Duplicate key'}
                  </p>
                  <div className="analysis-actions">
                    <Button
                      variant="outline"
                      disabled={!text}
                      onClick={() =>
                        onLocate({ range: reference.range, label })
                      }
                    >
                      Locate {label.toLowerCase()}
                    </Button>
                    <Button
                      variant="outline"
                      aria-expanded={checking === index}
                      onClick={() =>
                        setChecking(checking === index ? null : index)
                      }
                    >
                      Verification for {label.toLowerCase()}
                    </Button>
                  </div>
                  {checking === index && (
                    <ReferenceEvidence {...props} index={index} />
                  )}
                </li>
              )
            })}
          </ul>
          <PageControls
            className="analysis-actions"
            aria-label="Reference pages"
          >
            <Button
              variant="outline"
              disabled={loading || referenceOffset === 0}
              onClick={() => {
                setChecking(null)
                setReferenceOffset(Math.max(0, referenceOffset - 25))
              }}
            >
              Previous references
            </Button>
            <Button
              variant="outline"
              disabled={loading || data.nextReferenceOffset === null}
              onClick={() => {
                setChecking(null)
                setReferenceOffset(data.nextReferenceOffset ?? referenceOffset)
              }}
            >
              Next references
            </Button>
            <p role="status">
              {pageRange(
                'References',
                data.references.map((item) => item.referenceIndex),
                data.referenceCount,
              )}
            </p>
          </PageControls>
        </>
      ) : (
        <p>No bibliography entries were detected.</p>
      )}
    </div>
  )
}

export function CitationReview(props: ReportReviewProps) {
  const [open, setOpen] = useState(false)
  return (
    <Card className="document-card report-review">
      <details onToggle={(event) => setOpen(event.currentTarget.open)}>
        <summary>Citation review</summary>
        {open && <CitationFindings {...props} />}
      </details>
    </Card>
  )
}
