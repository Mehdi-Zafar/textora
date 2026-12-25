import { useId } from 'react'
import { Card } from '@textora/ui'
import type { ViewSource } from './report-view-api'

export type NamedReportSource = ViewSource & { title: string }

const origins = {
  LOCAL_FILE: 'Uploaded reference file',
  PASTED_TEXT: 'Pasted reference text',
  DOCUMENT_VERSION: 'Library document',
  EXTERNAL: 'Open-access article',
}
const outcomes = {
  complete: 'Complete',
  truncated: 'Truncated',
  'input-limit': 'Input limit',
  unavailable: 'Unavailable',
}
const number = new Intl.NumberFormat()

function SourceDetails({ source }: { source: NamedReportSource }) {
  const { coverage, provenance, reference, matchedWords, excluded } = source
  return (
    <section className="source-details" aria-label="Source details">
      <h3>{source.title}</h3>
      <dl>
        <div>
          <dt>Provenance</dt>
          <dd>{provenance ? origins[provenance.origin] : 'Unavailable'}</dd>
        </div>
        {reference && (
          <div>
            <dt>Version</dt>
            <dd>{reference.versionNumber}</dd>
          </div>
        )}
        {source.external && (
          <>
            <div>
              <dt>Article</dt>
              <dd>
                <a className="analysis-text-link" href={source.external.url}>
                  Open Europe PMC record
                </a>
              </dd>
            </div>
            <div>
              <dt>Authors</dt>
              <dd>{source.external.authors.join(', ') || 'Unavailable'}</dd>
            </div>
            <div>
              <dt>Retrieved</dt>
              <dd>{source.external.retrievedAt.slice(0, 10)}</dd>
            </div>
          </>
        )}
        {provenance && (
          <div>
            <dt>Recorded license</dt>
            <dd>{provenance.license ?? 'Unspecified'}</dd>
          </div>
        )}
        <div>
          <dt>Exact comparison</dt>
          <dd>{outcomes[coverage.exact]}</dd>
        </div>
        <div>
          <dt>Near-exact comparison</dt>
          <dd>{outcomes[coverage.nearExact]}</dd>
        </div>
        <div>
          <dt>Eligible words matched</dt>
          <dd>
            {excluded
              ? 'Excluded by report filters'
              : matchedWords === null
                ? 'Unavailable'
                : number.format(matchedWords)}
          </dd>
        </div>
      </dl>
    </section>
  )
}

export function SourcePanel({
  sources,
  filter,
  activeSource,
  onFilter,
}: {
  sources: NamedReportSource[]
  filter: string | null
  activeSource?: NamedReportSource
  onFilter: (sourceId: string | null) => void
}) {
  const radioGroup = useId()
  return (
    <Card className="document-card">
      <h2>Sources</h2>
      {sources.length ? (
        <fieldset className="source-options">
          <legend className="sr-only">Source highlights</legend>
          <label className="analysis-choice">
            <input
              type="radio"
              name={radioGroup}
              checked={filter === null}
              onChange={() => onFilter(null)}
            />
            <span>All sources</span>
          </label>
          {sources.map((source) => (
            <label key={source.sourceId} className="analysis-choice">
              <input
                type="radio"
                name={radioGroup}
                checked={filter === source.sourceId}
                onChange={() => onFilter(source.sourceId)}
              />
              <span>
                <strong>{source.title}</strong>
                <small>
                  {source.excluded
                    ? 'Excluded'
                    : `${number.format(source.matches.length)} ${source.matches.length === 1 ? 'match' : 'matches'}`}
                </small>
              </span>
            </label>
          ))}
        </fieldset>
      ) : (
        <p>No sources were saved for this report.</p>
      )}
      {activeSource && <SourceDetails source={activeSource} />}
      {sources.length > 1 && (
        <p className="analysis-caption">
          Sources can match the same eligible words.
        </p>
      )}
    </Card>
  )
}
