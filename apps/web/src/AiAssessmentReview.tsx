import { useState } from 'react'
import { useQuery } from '@tanstack/react-query'
import { Button, Card } from '@textora/ui'
import { ApiError } from './api'
import type { ReportReviewProps } from './report-view-api'

const labels = {
  low: 'Low indicator',
  elevated: 'Elevated indicator',
  uncertain: 'Uncertain',
  unsupported: 'Unsupported passage',
}
const passageReasons = {
  'short-text': 'Too short',
  'unsupported-language': 'English prose could not be established',
  'damaged-text': 'Text extraction produced unreadable characters',
  'input-limit': 'Passage exceeds the input limits',
}

function AssessmentResults({
  api,
  ownerId,
  jobId,
  documentId,
  versionId,
  text,
  onLocate,
}: ReportReviewProps) {
  const query = useQuery({
    queryKey: ['analysis', ownerId, jobId, 'ai-assessment'],
    queryFn: async ({ signal }) => {
      const result = await api.aiAssessmentReport(jobId, signal)
      if (
        result.jobId !== jobId ||
        result.documentId !== documentId ||
        result.versionId !== versionId
      )
        throw new ApiError('INVALID_RESPONSE')
      return result
    },
    retry: false,
  })
  if (query.isPending)
    return <p role="status">Loading AI writing assessment…</p>
  if (query.isError)
    return (
      <>
        <p role="alert">The AI writing assessment could not be loaded.</p>
        <Button
          variant="outline"
          disabled={query.isFetching}
          onClick={() => void query.refetch()}
        >
          Retry AI writing assessment
        </Button>
      </>
    )
  const { status, reason, model, revision, coverage, passages } = query.data
  if (status === 'unavailable') {
    const pending = reason === 'independent-evaluation-pending'
    return (
      <div className="analysis-stack">
        <p role="status">
          {pending
            ? 'AI writing assessment is unavailable pending independent evaluation.'
            : 'The local assessment service is unavailable.'}
        </p>
        {!pending && (
          <Button
            variant="outline"
            disabled={query.isFetching}
            onClick={() => void query.refetch()}
          >
            Retry AI writing assessment
          </Button>
        )}
      </div>
    )
  }
  return (
    <div className="analysis-stack">
      {status === 'unsupported' ? (
        <p role="status">
          {reason === 'unsupported-format'
            ? 'This document format is outside the assessed scope.'
            : 'No eligible English passages were found.'}
        </p>
      ) : (
        <>
          <p>
            {model} · Revision{' '}
            <code title={revision}>{revision.slice(0, 12)}</code>
          </p>
          <p>
            Indicators reflect statistical patterns in individual passages.
            Authorship and misconduct require separate evidence.
          </p>
          {status === 'uncertain' && (
            <p role="status">
              The eligible passages yielded uncertain results.
            </p>
          )}
        </>
      )}
      {coverage?.truncated && (
        <p role="status">
          Assessment reached its review limit. Some text remains unreviewed.
        </p>
      )}
      {passages.length > 0 && (
        <ul className="report-review-list">
          {passages.map((passage, index) => (
            <li key={passage.range.join('-')}>
              <p>
                <strong>Passage {index + 1}</strong> · {labels[passage.state]}
                {passage.reason && ` · ${passageReasons[passage.reason]}`}
              </p>
              <Button
                variant="outline"
                disabled={!text}
                onClick={() =>
                  onLocate({
                    range: passage.range,
                    label: `Assessment passage ${index + 1}`,
                  })
                }
              >
                Locate assessment passage {index + 1}
              </Button>
            </li>
          ))}
        </ul>
      )}
    </div>
  )
}

export function AiAssessmentReview(props: ReportReviewProps) {
  const [open, setOpen] = useState(false)
  return (
    <Card className="document-card report-review">
      <details onToggle={(event) => setOpen(event.currentTarget.open)}>
        <summary>AI writing assessment</summary>
        {open && <AssessmentResults {...props} />}
      </details>
    </Card>
  )
}
