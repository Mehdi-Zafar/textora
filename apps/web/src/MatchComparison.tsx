import type { ReactNode } from 'react'
import { useQuery } from '@tanstack/react-query'
import { Link } from 'react-router'
import { Button, Card } from '@textora/ui'
import type { ReportComparison } from './analysis-api'
import type { ReaderMatch } from './report-view-api'
import { ApiError, type ApiClient } from './api'

export type SelectedMatch = ReaderMatch & {
  sourceId: string
  sourceTitle: string
  matchIndex: number
}
type Side = 'submitted' | 'source'
type Alignment = ReportComparison['alignment']

const operations = {
  equal: 'Aligned',
  substitution: 'Replaced',
  insertion: 'Added in submission',
  deletion: 'Omitted from submission',
}
const number = new Intl.NumberFormat()

function passageText(
  passage: ReportComparison[Side],
  steps: Alignment,
  side: Side,
) {
  const nodes: ReactNode[] = []
  let offset = 0
  for (const step of steps) {
    const range = step[side]
    if (step.operation === 'equal' || !range) continue
    const start = range[0] - passage.range[0]
    const end = Math.min(passage.text.length, range[1] - passage.range[0])
    if (start < offset || start >= end) continue
    nodes.push(
      passage.text.slice(offset, start),
      <mark key={start} data-operation={step.operation}>
        {passage.text.slice(start, end)}
      </mark>,
    )
    offset = end
  }
  nodes.push(passage.text.slice(offset))
  return nodes
}

function Passage({
  passage,
  steps,
  side,
  title,
  link,
}: {
  passage: ReportComparison[Side]
  steps: Alignment
  side: Side
  title?: string
  link?: ReactNode
}) {
  const heading = side === 'submitted' ? 'Submitted passage' : 'Source passage'
  return (
    <section className="comparison-passage" aria-label={heading}>
      <h3>{heading}</h3>
      {title && <p>{title}</p>}
      <pre
        role="group"
        className="preview-text"
        tabIndex={0}
        aria-label={`${heading} text`}
      >
        {passageText(passage, steps, side)}
      </pre>
      {passage.truncated && (
        <p className="analysis-caption">
          Long passage. The text shown is an excerpt.
        </p>
      )}
      {link}
      <h4>Citation context</h4>
      {passage.citations === null ? (
        <p className="analysis-caption">
          Citation markers are unavailable for this text.
        </p>
      ) : passage.citations.length ? (
        <ul className="comparison-citations">
          {passage.citations.map(({ range, text, truncated }) => (
            <li key={range[0]}>
              {text}
              {truncated && '…'}
            </li>
          ))}
        </ul>
      ) : (
        <p className="analysis-caption">
          No nearby citation markers were recorded.
        </p>
      )}
    </section>
  )
}

function wordPositions(start: number, count: number) {
  if (!count) return 'None'
  return count === 1
    ? number.format(start)
    : `${number.format(start)}–${number.format(start + count - 1)}`
}

function EditLegend({ steps }: { steps: Alignment }) {
  const used = (['substitution', 'insertion', 'deletion'] as const).filter(
    (operation) => steps.some((step) => step.operation === operation),
  )
  if (!used.length) return null
  return (
    <p className="reader-legend">
      {used.map((operation) => (
        <mark key={operation} data-operation={operation}>
          {operations[operation]}
        </mark>
      ))}
      <span>Underline styles show how the passages differ.</span>
    </p>
  )
}

function AlignmentTable({ steps }: { steps: Alignment }) {
  let submitted = 1
  let source = 1
  return (
    <table className="comparison-alignment">
      <caption>Saved word alignment</caption>
      <thead>
        <tr>
          <th scope="col">Operation</th>
          <th scope="col">Submitted words</th>
          <th scope="col">Source words</th>
        </tr>
      </thead>
      <tbody>
        {steps.map(({ operation, wordCount }, index) => {
          const left = operation === 'deletion' ? 0 : wordCount
          const right = operation === 'insertion' ? 0 : wordCount
          const row = (
            <tr key={index} data-operation={operation}>
              <th scope="row">{operations[operation]}</th>
              <td>{wordPositions(submitted, left)}</td>
              <td>{wordPositions(source, right)}</td>
            </tr>
          )
          submitted += left
          source += right
          return row
        })}
      </tbody>
    </table>
  )
}

export function MatchComparison({
  api,
  ownerId,
  jobId,
  match,
  id,
}: {
  api: ApiClient
  ownerId: string
  jobId: string
  match: SelectedMatch
  id: string
}) {
  const { sourceId, matchIndex } = match
  const comparison = useQuery({
    queryKey: ['analysis', ownerId, 'comparison', jobId, sourceId, matchIndex],
    queryFn: async ({ signal }) => {
      const detail = await api.reportComparison(
        jobId,
        sourceId,
        matchIndex,
        signal,
      )
      if (
        detail.jobId !== jobId ||
        detail.sourceId !== sourceId ||
        detail.matchIndex !== matchIndex ||
        detail.type !== match.type ||
        detail.submitted.range.some(
          (offset, index) => offset !== match.submitted[index],
        )
      )
        throw new ApiError('INVALID_RESPONSE')
      return detail
    },
    retry: false,
  })
  const detail = comparison.data
  return (
    <Card className="document-card match-comparison">
      <h2 id={id} tabIndex={-1}>
        Match comparison
      </h2>
      {comparison.isPending ? (
        <p role="status">Loading matched passages…</p>
      ) : comparison.isError ? (
        <>
          <p role="alert">The selected match could not be loaded.</p>
          <Button
            variant="outline"
            disabled={comparison.isFetching}
            onClick={() => void comparison.refetch()}
          >
            Retry comparison
          </Button>
        </>
      ) : (
        detail && (
          <>
            <EditLegend steps={detail.alignment} />
            <div className="comparison-passages">
              <Passage
                passage={detail.submitted}
                steps={detail.alignment}
                side="submitted"
              />
              <Passage
                passage={detail.source}
                steps={detail.alignment}
                side="source"
                title={match.sourceTitle}
                link={
                  detail.reference ? (
                    <Link
                      className="analysis-text-link"
                      to={`/documents/${detail.reference.documentId}`}
                    >
                      Open reference document
                    </Link>
                  ) : (
                    <a
                      className="analysis-text-link"
                      href={api.sourceRecord(sourceId)}
                    >
                      Open private source record
                    </a>
                  )
                }
              />
            </div>
            <AlignmentTable steps={detail.alignment} />
          </>
        )
      )}
    </Card>
  )
}
