import { useEffect, useId, useMemo, useRef, useState, type Ref } from 'react'
import { useQuery } from '@tanstack/react-query'
import { Button, Card, PageControls } from '@textora/ui'
import type { ApiClient } from './api'
import { AiAssessmentReview } from './AiAssessmentReview'
import { CitationReview } from './CitationReview'
import { MatchComparison, type SelectedMatch } from './MatchComparison'
import type { ReportPassage, ViewMatch } from './report-view-api'
import { SourcePanel, type NamedReportSource } from './SourcePanel'
import { WritingReview } from './WritingReview'

const partSize = 20_000
const label = { exact: 'Exact', 'near-exact': 'Near-exact' }
type HighlightMatch = SelectedMatch & ViewMatch
type Range = ViewMatch['submitted']

function safeBoundary(text: string, offset: number) {
  // Move a boundary off the low half of a supplementary character.
  return /[\uDC00-\uDFFF]/u.test(text.charAt(offset)) ? offset - 1 : offset
}

function matchPart(text: string, offset: number) {
  const part = Math.floor(offset / partSize)
  const boundary = safeBoundary(text, (part + 1) * partSize)
  return offset === boundary ? part + 1 : part
}

function highlightedText(
  text: string,
  from: number,
  to: number,
  matches: HighlightMatch[],
  excluded: Range[],
  selected: HighlightMatch | undefined,
  passage: ReportPassage | null,
  focusTarget: Ref<HTMLElement>,
  statusId: string,
) {
  if (from >= to) return null
  type Layer = ViewMatch['type'] | 'excluded' | 'selected' | 'passage'
  const counts = () => ({
    exact: 0,
    'near-exact': 0,
    excluded: 0,
    selected: 0,
    passage: 0,
  })
  const events = new Map<number, ReturnType<typeof counts>>()
  function addRange([start, end]: Range, layer: Layer) {
    if (end <= from || start >= to) return
    const open = Math.max(from, start)
    const close = Math.min(to, end)
    const enter = events.get(open) ?? counts()
    const exit = events.get(close) ?? counts()
    enter[layer]++
    exit[layer]--
    events.set(open, enter)
    events.set(close, exit)
  }
  for (const match of matches) {
    if (match.submitted[0] >= to) break
    for (const range of match.highlights) {
      addRange(range, match.type)
      if (match === selected) addRange(range, 'selected')
    }
  }
  for (const range of excluded) {
    if (range[0] >= to) break
    addRange(range, 'excluded')
  }
  if (passage) addRange(passage.range, 'passage')
  if (!events.has(to)) events.set(to, counts())

  const blocks: {
    start: number
    end: number
    type: string
    active: boolean
    located: boolean
  }[] = []
  const visible = counts()
  let start = from
  for (const [end, changes] of [...events].sort(([a], [b]) => a - b)) {
    if (end > start) {
      const active = !visible.excluded && visible.selected > 0
      const located = visible.passage > 0
      const type = visible.excluded
        ? ''
        : active
          ? selected!.type
          : [visible.exact && 'exact', visible['near-exact'] && 'near-exact']
              .filter(Boolean)
              .join(' ')
      const previous = blocks.at(-1)
      if (
        previous?.type === type &&
        previous.active === active &&
        previous.located === located
      )
        previous.end = end
      else blocks.push({ start, end, type, active, located })
    }
    visible.exact += changes.exact
    visible['near-exact'] += changes['near-exact']
    visible.excluded += changes.excluded
    visible.selected += changes.selected
    visible.passage += changes.passage
    start = end
  }
  let focusAssigned = false
  return blocks.map(({ start, end, type, active, located }) => {
    const value = text.slice(start, end)
    if (!type && !located) return value
    const focus = (passage ? located : active) && !focusAssigned
    if (focus) focusAssigned = true
    return (
      <mark
        key={start}
        data-match={type || undefined}
        data-passage={located || undefined}
        className={active || located ? 'reader-selected' : undefined}
        ref={focus ? focusTarget : undefined}
        tabIndex={focus ? -1 : undefined}
        aria-describedby={focus ? statusId : undefined}
      >
        {value}
      </mark>
    )
  })
}

function DocumentReader({
  text,
  matches,
  excluded,
  omitted,
  scoped,
  onMatch,
  comparisonId,
  passage,
  onClearPassage,
}: {
  text: string
  matches: HighlightMatch[]
  excluded: Range[]
  omitted: boolean
  scoped: boolean
  onMatch: (match: SelectedMatch) => void
  comparisonId: string
  passage: ReportPassage | null
  onClearPassage: () => void
}) {
  const first = scoped ? matches[0] : undefined
  const [index, setIndex] = useState(first ? 0 : -1)
  const [manualPart, setPart] = useState(() =>
    first ? matchPart(text, first.focusStart) : 0,
  )
  const statusId = useId()
  const viewport = useRef<HTMLPreElement>(null)
  const focusTarget = useRef<HTMLElement>(null)
  const focusOnNavigation = useRef(false)
  const selected = matches[index]
  const part = passage ? matchPart(text, passage.range[0]) : manualPart
  const parts = Math.ceil(text.length / partSize)
  const from = safeBoundary(text, part * partSize)
  const to = safeBoundary(text, Math.min((part + 1) * partSize, text.length))

  useEffect(() => {
    const target = focusTarget.current
    const reader = viewport.current
    if (!reader) return
    reader.scrollTop = 0
    if (!target) return
    if (focusOnNavigation.current || passage) {
      focusOnNavigation.current = false
      target.focus({ preventScroll: true })
      target.scrollIntoView?.({ block: 'start' })
    } else if (scoped) {
      const offset =
        target.getBoundingClientRect().top - reader.getBoundingClientRect().top
      if (offset >= reader.clientHeight) reader.scrollTop = offset
    }
  }, [index, part, scoped, passage])

  function navigate(nextIndex: number) {
    const match = matches[nextIndex]
    if (!match) return
    focusOnNavigation.current = true
    onClearPassage()
    onMatch(match)
    setIndex(nextIndex)
    setPart(matchPart(text, match.focusStart))
  }

  return (
    <>
      {omitted && (
        <p role="status">
          Some saved ranges could not be located in this text.
        </p>
      )}
      {matches.length > 0 ? (
        <>
          <p className="reader-legend">
            <mark data-match="exact">Exact</mark>
            <mark data-match="near-exact">Near-exact</mark>
            <span>Highlights show eligible words in the current view.</span>
          </p>
          <nav className="analysis-actions" aria-label="Match navigation">
            <Button
              variant="outline"
              disabled={index <= 0}
              onClick={() => navigate(index - 1)}
            >
              Previous match
            </Button>
            <Button
              variant="outline"
              disabled={index + 1 >= matches.length}
              onClick={() => navigate(index + 1)}
            >
              Next match
            </Button>
            <p id={passage ? undefined : statusId} role="status">
              {selected
                ? `Match ${index + 1} of ${matches.length} · ${label[selected.type]}`
                : `${matches.length} ${matches.length === 1 ? 'match' : 'matches'}`}
              {selected && (
                <span className="reader-match-source">
                  {selected.sourceTitle}
                </span>
              )}
            </p>
            {selected && (
              <a className="analysis-text-link" href={`#${comparisonId}`}>
                Compare passages
              </a>
            )}
          </nav>
        </>
      ) : (
        <p>
          {omitted
            ? 'No highlights are available.'
            : scoped
              ? 'No matches from this source under the current filters.'
              : 'No matches under the current filters.'}
        </p>
      )}
      {passage && (
        <p id={statusId} role="status">
          Located {passage.label.toLowerCase()}.
        </p>
      )}
      <pre
        ref={viewport}
        role="group"
        className="preview-text"
        tabIndex={0}
        aria-label="Extracted submission text"
      >
        {highlightedText(
          text,
          from,
          to,
          matches,
          excluded,
          selected,
          passage,
          focusTarget,
          statusId,
        )}
      </pre>
      {parts > 1 && (
        <PageControls
          className="analysis-actions"
          aria-label="Submission text parts"
        >
          <Button
            variant="outline"
            disabled={part === 0}
            onClick={() => {
              onClearPassage()
              setPart(part - 1)
            }}
          >
            Previous text
          </Button>
          <Button
            variant="outline"
            disabled={part + 1 >= parts}
            onClick={() => {
              onClearPassage()
              setPart(part + 1)
            }}
          >
            Next text
          </Button>
          <p role="status">
            Part {part + 1} of {parts}
          </p>
        </PageControls>
      )}
    </>
  )
}

export function ReportReader({
  api,
  ownerId,
  jobId,
  documentId,
  versionId,
  sources,
  excludedRanges,
}: {
  api: ApiClient
  ownerId: string
  jobId: string
  documentId: string
  versionId: string
  sources: NamedReportSource[]
  excludedRanges: Range[]
}) {
  const [filter, setFilter] = useState<string | null>(null)
  const [selection, setSelection] = useState<SelectedMatch | null>(null)
  const [passage, setPassage] = useState<ReportPassage | null>(null)
  const comparisonId = useId()
  const preview = useQuery({
    queryKey: ['documents', ownerId, 'preview', documentId, versionId],
    queryFn: ({ signal }) => api.preview(documentId, versionId, signal),
    retry: false,
  })
  const text = preview.data?.status === 'ready' ? preview.data.text : ''
  const evidence = useMemo(() => {
    const saved = sources.flatMap(({ sourceId, title, matches }) =>
      !filter || filter === sourceId
        ? matches.map((match) => ({
            ...match,
            sourceId,
            sourceTitle: title,
          }))
        : [],
    )
    const fits = ([start, end]: Range) =>
      start < end &&
      end <= text.length &&
      safeBoundary(text, start) === start &&
      safeBoundary(text, end) === end
    if (!excludedRanges.every(fits))
      return { matches: [], omitted: true, excluded: [] }
    const matches = saved
      .filter(
        ({ submitted, highlights, focusStart }) =>
          fits(submitted) &&
          highlights.every(fits) &&
          highlights.some(
            ([start, end]) => start <= focusStart && focusStart < end,
          ),
      )
      .sort(
        (a, b) =>
          a.submitted[0] - b.submitted[0] || a.submitted[1] - b.submitted[1],
      )
    return {
      matches,
      omitted: matches.length !== saved.length,
      excluded: excludedRanges,
    }
  }, [sources, filter, text, excludedRanges])
  const activeMatch = text
    ? (selection ?? (filter ? evidence.matches[0] : undefined))
    : undefined
  const activeSource = sources.find(
    ({ sourceId }) => sourceId === (filter ?? activeMatch?.sourceId),
  )
  const canLocate =
    passage &&
    passage.range[0] >= 0 &&
    passage.range[1] > passage.range[0] &&
    passage.range[1] <= text.length &&
    passage.range.every((offset) => safeBoundary(text, offset) === offset)
  const review = {
    api,
    ownerId,
    jobId,
    documentId,
    versionId,
    text,
    onLocate: setPassage,
  }

  return (
    <div className="report-evidence">
      <SourcePanel
        sources={sources}
        filter={filter}
        activeSource={activeSource}
        onFilter={(sourceId) => {
          setFilter(sourceId)
          setSelection(null)
        }}
      />
      <Card className="document-card report-reader">
        <h2>Submitted text</h2>
        {passage && !canLocate && (
          <p role="alert">
            This saved passage could not be located in the submitted text.
          </p>
        )}
        {preview.isPending ? (
          <p role="status">Loading submitted text…</p>
        ) : preview.isError ? (
          <>
            <p role="alert">The submitted text could not be loaded.</p>
            <Button
              variant="outline"
              disabled={preview.isFetching}
              onClick={() => void preview.refetch()}
            >
              Retry submitted text
            </Button>
          </>
        ) : text ? (
          <DocumentReader
            key={filter ?? 'all'}
            text={text}
            {...evidence}
            scoped={filter !== null}
            onMatch={setSelection}
            comparisonId={comparisonId}
            passage={canLocate ? passage : null}
            onClearPassage={() => setPassage(null)}
          />
        ) : (
          <p>The extracted text for this version is unavailable.</p>
        )}
      </Card>
      {activeMatch && (
        <MatchComparison
          api={api}
          ownerId={ownerId}
          jobId={jobId}
          match={activeMatch}
          id={comparisonId}
        />
      )}
      <CitationReview {...review} />
      <WritingReview {...review} />
      <AiAssessmentReview {...review} />
    </div>
  )
}
