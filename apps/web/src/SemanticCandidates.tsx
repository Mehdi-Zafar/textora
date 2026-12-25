import { useMutation } from '@tanstack/react-query'
import { Button, Card } from '@textora/ui'
import type { ApiClient } from './api'

export function SemanticCandidates({
  api,
  jobId,
}: {
  api: ApiClient
  jobId: string
}) {
  const review = useMutation({
    mutationFn: () => api.semanticCandidates(jobId),
    gcTime: 0,
  })
  const data = review.data
  return (
    <Card className="document-card">
      <h2>Semantic candidates</h2>
      <p>
        Explore similar passages in this report’s selected, indexed private
        sources. Review both excerpts before drawing a conclusion. The verified
        score uses lexical evidence only.
      </p>
      <div className="analysis-actions">
        <Button
          variant="outline"
          disabled={review.isPending}
          onClick={() => review.mutate()}
        >
          {review.isPending
            ? 'Searching passages…'
            : 'Find semantic candidates'}
        </Button>
      </div>
      {review.isError && (
        <p role="alert">
          Semantic candidates are unavailable. Try again later.
        </p>
      )}
      {data && (
        <>
          <p role="status">
            Compared {data.coverage.queryWindows} submission windows against{' '}
            {data.coverage.comparedSources} of {data.coverage.requestedSources}{' '}
            selected sources. {data.candidates.length} candidates shown.
          </p>
          {(data.coverage.queryTruncated ||
            data.coverage.truncatedSources > 0) && (
            <p>Some passages exceeded the indexing or analysis limits.</p>
          )}
          {data.candidates.length > 0 && (
            <ul className="analysis-stack">
              {data.candidates.map((candidate) => (
                <li key={`${candidate.sourceId}-${candidate.source.range[0]}`}>
                  <h3>{candidate.provenance?.title ?? 'Private source'}</h3>
                  {candidate.provenance?.license && (
                    <p>{candidate.provenance.license}</p>
                  )}
                  <dl>
                    <dt>Submitted excerpt</dt>
                    <dd>
                      {candidate.submitted.text}
                      {candidate.submitted.truncated ? '…' : ''}
                    </dd>
                    <dt>Source excerpt</dt>
                    <dd>
                      {candidate.source.text}
                      {candidate.source.truncated ? '…' : ''}
                    </dd>
                  </dl>
                </li>
              ))}
            </ul>
          )}
        </>
      )}
    </Card>
  )
}
