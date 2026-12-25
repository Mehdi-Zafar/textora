import { useId, useRef, useState, type FormEvent } from 'react'
import { Button, Card } from '@textora/ui'
import type { AnalysisFilters } from './analysis-api'
import type { NamedReportSource } from './SourcePanel'

const matchTypes = [
  { value: 'exact', label: 'Exact matches' },
  { value: 'near-exact', label: 'Near-exact matches' },
] as const

export function ReportFilters({
  saved,
  sources,
  busy,
  failed,
  applied,
  similarity,
  onApply,
  onReset,
}: {
  saved: AnalysisFilters
  sources: NamedReportSource[]
  busy: boolean
  failed: boolean
  applied: boolean
  similarity: string
  onApply: (filters: AnalysisFilters) => void
  onReset: () => void
}) {
  const [draft, setDraft] = useState(saved)
  const [minimum, setMinimum] = useState(String(saved.minimumMatchWords))
  const [invalid, setInvalid] = useState(false)
  const minimumId = useId()
  const minimumInput = useRef<HTMLInputElement>(null)

  function apply(event: FormEvent<HTMLFormElement>) {
    event.preventDefault()
    const minimumMatchWords = Number(minimum)
    if (
      !Number.isInteger(minimumMatchWords) ||
      minimumMatchWords < 5 ||
      minimumMatchWords > 50_000
    ) {
      setInvalid(true)
      minimumInput.current?.focus()
      return
    }
    onApply({ ...draft, minimumMatchWords })
  }

  function reset() {
    setDraft(saved)
    setMinimum(String(saved.minimumMatchWords))
    setInvalid(false)
    onReset()
  }

  return (
    <Card className="document-card">
      <h2>Report filters</h2>
      <form className="report-filter-form" noValidate onSubmit={apply}>
        <div className="report-filter-options">
          <fieldset className="analysis-settings" disabled={busy}>
            <legend>Match types</legend>
            {matchTypes.map(({ value, label }) => (
              <label key={value}>
                <input
                  type="checkbox"
                  checked={draft.matchTypes.includes(value)}
                  onChange={({ target }) => {
                    setDraft({
                      ...draft,
                      matchTypes: target.checked
                        ? [...draft.matchTypes, value]
                        : draft.matchTypes.filter((type) => type !== value),
                    })
                  }}
                />{' '}
                {label}
              </label>
            ))}
            <div className="document-fields">
              <label htmlFor={minimumId}>Minimum match length (words)</label>
              <input
                id={minimumId}
                ref={minimumInput}
                type="number"
                min={5}
                max={50_000}
                step={1}
                value={minimum}
                aria-invalid={invalid}
                aria-describedby={invalid ? `${minimumId}-error` : undefined}
                onChange={({ target }) => {
                  setMinimum(target.value)
                  setInvalid(false)
                }}
              />
              {invalid && (
                <p id={`${minimumId}-error`} role="alert">
                  Enter a minimum match length from 5 to 50,000 words.
                </p>
              )}
            </div>
          </fieldset>
          <fieldset className="analysis-settings" disabled={busy}>
            <legend>Text exclusions</legend>
            <label>
              <input
                type="checkbox"
                checked={draft.excludeQuotations}
                onChange={({ target }) =>
                  setDraft({ ...draft, excludeQuotations: target.checked })
                }
              />{' '}
              Exclude quotations
            </label>
            <label>
              <input
                type="checkbox"
                checked={draft.excludeBibliography}
                onChange={({ target }) =>
                  setDraft({ ...draft, excludeBibliography: target.checked })
                }
              />{' '}
              Exclude bibliography
            </label>
          </fieldset>
          {sources.length > 0 && (
            <fieldset
              className="analysis-settings report-filter-sources"
              disabled={busy}
            >
              <legend>Exclude sources</legend>
              <div>
                {sources.map(({ sourceId, title }) => (
                  <label key={sourceId}>
                    <input
                      type="checkbox"
                      checked={draft.excludedSourceIds.includes(sourceId)}
                      onChange={({ target }) => {
                        setDraft({
                          ...draft,
                          excludedSourceIds: target.checked
                            ? [...draft.excludedSourceIds, sourceId]
                            : draft.excludedSourceIds.filter(
                                (id) => id !== sourceId,
                              ),
                        })
                      }}
                    />{' '}
                    {title}
                  </label>
                ))}
              </div>
            </fieldset>
          )}
        </div>
        <div className="analysis-actions">
          <Button type="submit" disabled={busy}>
            {busy ? 'Applying filters…' : 'Apply filters'}
          </Button>
          <Button
            type="button"
            variant="outline"
            disabled={busy}
            onClick={reset}
          >
            Reset to saved settings
          </Button>
        </div>
        <p role="status" className="analysis-caption">
          {busy
            ? 'Applying filters…'
            : `${applied ? 'Viewing applied filters.' : 'Viewing saved settings.'} Verified similarity ${similarity}.`}
        </p>
        {failed && (
          <p role="alert">
            The filters could not be applied. The current view is still
            displayed.
          </p>
        )}
      </form>
    </Card>
  )
}
