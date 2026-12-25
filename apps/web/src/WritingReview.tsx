import { useState } from 'react'
import { useQuery } from '@tanstack/react-query'
import { Button, Card, PageControls } from '@textora/ui'
import { ApiError } from './api'
import type { ReportReviewProps } from './report-view-api'
import type { WritingSuggestion } from './writing-report-api'

function SuggestionGroup({
  category,
  suggestions,
  text,
  onLocate,
}: Pick<ReportReviewProps, 'text' | 'onLocate'> & {
  category: 'Grammar' | 'Spelling'
  suggestions: WritingSuggestion[]
}) {
  const [page, setPage] = useState(0)
  const size = 10
  const offset = page * size
  const name = category.toLowerCase()
  return (
    <section className="analysis-stack" aria-label={`${category} suggestions`}>
      <h3>
        {category} ({suggestions.length})
      </h3>
      <ul className="report-review-list">
        {suggestions.slice(offset, offset + size).map((suggestion, index) => {
          const { range, replacement, message, rule } = suggestion
          const label = `${category} suggestion ${offset + index + 1}`
          return (
            <li key={`${range.join('-')}-${rule}`}>
              <p>{message}</p>
              <p>
                {text && <>“{text.slice(...range)}” → </>}
                <strong>{replacement}</strong>
              </p>
              <Button
                variant="outline"
                disabled={!text}
                onClick={() => onLocate({ range, label })}
              >
                Locate {label.toLowerCase()}
              </Button>
            </li>
          )
        })}
      </ul>
      {suggestions.length > size && (
        <PageControls
          className="analysis-actions"
          aria-label={`${category} suggestion pages`}
        >
          <Button
            variant="outline"
            disabled={page === 0}
            onClick={() => setPage(page - 1)}
          >
            Previous {name} suggestions
          </Button>
          <Button
            variant="outline"
            disabled={offset + size >= suggestions.length}
            onClick={() => setPage(page + 1)}
          >
            Next {name} suggestions
          </Button>
          <p role="status">
            {category} suggestions {offset + 1}–
            {Math.min(offset + size, suggestions.length)} of{' '}
            {suggestions.length}
          </p>
        </PageControls>
      )}
    </section>
  )
}

function WritingFindings({
  api,
  ownerId,
  jobId,
  documentId,
  versionId,
  text,
  onLocate,
}: ReportReviewProps) {
  const query = useQuery({
    queryKey: ['analysis', ownerId, jobId, 'writing'],
    queryFn: async ({ signal }) => {
      const data = await api.writingReport(jobId, signal)
      if (
        data.jobId !== jobId ||
        data.versionId !== versionId ||
        data.documentId !== documentId
      )
        throw new ApiError('INVALID_RESPONSE')
      return data
    },
    retry: false,
  })
  if (query.isPending) return <p role="status">Loading writing feedback…</p>
  if (query.isError)
    return (
      <>
        <p role="alert">Writing feedback could not be loaded.</p>
        <Button
          variant="outline"
          disabled={query.isFetching}
          onClick={() => void query.refetch()}
        >
          Retry writing feedback
        </Button>
      </>
    )
  const { status, metrics, suggestions, truncated } = query.data
  if (status === 'unsupported-language')
    return <p>Writing feedback requires detectable English prose.</p>
  if (status === 'empty') return <p>No eligible writing text was found.</p>
  if (!metrics)
    return <p>Writing feedback is unavailable for this saved version.</p>
  const grammar = suggestions.filter(({ category }) => category === 'grammar')
  const spelling = suggestions.filter(({ category }) => category === 'spelling')
  return (
    <div className="analysis-stack">
      <h3>Readability and structure</h3>
      <dl className="writing-metrics">
        <div>
          <dt>Words</dt>
          <dd>{metrics.words}</dd>
        </div>
        <div>
          <dt>Sentences</dt>
          <dd>{metrics.sentences}</dd>
        </div>
        <div>
          <dt>Paragraphs</dt>
          <dd>{metrics.paragraphs}</dd>
        </div>
        <div>
          <dt>Distinct words</dt>
          <dd>{metrics.uniqueWords}</dd>
        </div>
        <div>
          <dt>Average words per sentence</dt>
          <dd>{metrics.averageWordsPerSentence}</dd>
        </div>
        <div>
          <dt>Average words per paragraph</dt>
          <dd>{metrics.averageWordsPerParagraph}</dd>
        </div>
        <div>
          <dt>Longest sentence</dt>
          <dd>{metrics.longestSentenceWords} words</dd>
        </div>
        <div>
          <dt>Flesch Reading Ease</dt>
          <dd>{metrics.fleschReadingEase}</dd>
        </div>
        <div>
          <dt>Flesch–Kincaid grade level</dt>
          <dd>{metrics.fleschKincaidGrade}</dd>
        </div>
      </dl>
      <p>
        Readability scores use estimated syllables and can vary on short
        samples.
      </p>
      <h3>Repeated words</h3>
      {metrics.repeatedWords.length ? (
        <ul className="report-review-list">
          {metrics.repeatedWords.map(({ word, count }) => (
            <li key={word}>
              {word} · {count} occurrences
            </li>
          ))}
        </ul>
      ) : (
        <p>No repeated content words were found.</p>
      )}
      {truncated && (
        <p role="status">Some suggestions exceeded the review limits.</p>
      )}
      {!suggestions.length && (
        <p>
          No grammar or spelling suggestions were found by the local checks.
        </p>
      )}
      {grammar.length > 0 && (
        <SuggestionGroup
          category="Grammar"
          suggestions={grammar}
          text={text}
          onLocate={onLocate}
        />
      )}
      {spelling.length > 0 && (
        <SuggestionGroup
          category="Spelling"
          suggestions={spelling}
          text={text}
          onLocate={onLocate}
        />
      )}
    </div>
  )
}

export function WritingReview(props: ReportReviewProps) {
  const [open, setOpen] = useState(false)
  return (
    <Card className="document-card report-review">
      <details onToggle={(event) => setOpen(event.currentTarget.open)}>
        <summary>Writing feedback</summary>
        {open && <WritingFindings {...props} />}
      </details>
    </Card>
  )
}
