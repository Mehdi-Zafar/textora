import { useRef, useState, type FormEvent } from 'react'
import {
  useInfiniteQuery,
  useMutation,
  useQuery,
  useQueryClient,
} from '@tanstack/react-query'
import { ArrowLeft, FileText, Play, Search, X } from 'lucide-react'
import { Link, useNavigate, useParams, useSearchParams } from 'react-router'
import { Button, Card } from '@textora/ui'
import { ApiError, type ApiClient, type DocumentRecord } from './api'
import {
  providerNames,
  type AnalysisConfiguration,
  type AnalysisFilters,
  type ProviderId,
} from './analysis-api'
import { ContentPage } from './AppShell'

export type Choice = AnalysisConfiguration['references'][number]
type Submission = AnalysisConfiguration['document'] | DocumentRecord
const maxReferences = 20

export function DocumentPicker({
  api,
  ownerId,
  kind,
  disabled,
  choice,
  selected,
  checkedDocuments = [],
  pickLimit,
  onPick,
}: {
  api: ApiClient
  ownerId: string
  kind: 'submission' | 'reference' | 'batch'
  disabled: boolean
  choice?: Submission
  selected: readonly Choice[]
  checkedDocuments?: readonly string[]
  pickLimit?: number
  onPick: (document: DocumentRecord) => void
}) {
  const [search, setSearch] = useState('')
  const [query, setQuery] = useState('')
  const documents = useInfiniteQuery({
    queryKey: ['analysis', ownerId, 'documents', query],
    initialPageParam: undefined as string | undefined,
    queryFn: ({ pageParam, signal }) => api.documents(query, pageParam, signal),
    getNextPageParam: (page) => page.nextCursor ?? undefined,
    retry: false,
  })
  const rows = documents.data?.pages.flatMap((page) => page.documents) ?? []
  const isReference = kind === 'reference'
  const isBatch = kind === 'batch'

  return (
    <div className="analysis-picker">
      <div className="library-search">
        <label className="sr-only" htmlFor={`analysis-search-${kind}`}>
          {isReference
            ? 'Search reference documents'
            : 'Search documents to analyze'}
        </label>
        <input
          id={`analysis-search-${kind}`}
          type="search"
          placeholder="Search document titles"
          maxLength={120}
          value={search}
          disabled={disabled}
          onChange={(event) => setSearch(event.target.value)}
          onKeyDown={(event) => {
            if (event.key === 'Enter') {
              event.preventDefault()
              setQuery(search.trim())
            }
          }}
        />
        <Button
          variant="outline"
          disabled={disabled}
          onClick={() => setQuery(search.trim())}
        >
          <Search size={16} aria-hidden="true" /> Search
        </Button>
      </div>
      {documents.isPending && <p role="status">Loading documents…</p>}
      {documents.isError && (
        <div className="analysis-actions">
          <p role="alert">Documents could not be loaded.</p>
          <Button variant="outline" onClick={() => void documents.refetch()}>
            Reload documents
          </Button>
        </div>
      )}
      {documents.isSuccess && !rows.length && (
        <p role="status">
          {query
            ? 'No documents match this search.'
            : 'Add a document to your library to get started.'}
        </p>
      )}
      {rows.length > 0 && (
        <ul
          className="analysis-choices"
          aria-label={
            isReference ? 'Library references' : 'Documents to analyze'
          }
        >
          {rows.map((document) => {
            const self =
              isReference &&
              (choice?.id === document.id ||
                checkedDocuments.includes(document.id))
            const checked = isReference
              ? selected.some((item) => item.id === document.version.id)
              : isBatch
                ? checkedDocuments.includes(document.id)
                : choice?.id === document.id
            return (
              <li key={document.id}>
                <label className="analysis-choice">
                  <input
                    type={kind === 'submission' ? 'radio' : 'checkbox'}
                    name={kind === 'submission' ? 'submission' : undefined}
                    checked={checked}
                    disabled={
                      disabled ||
                      self ||
                      document.version.analysisReady === false ||
                      (isBatch &&
                        !checked &&
                        checkedDocuments.length >= (pickLimit ?? 5)) ||
                      (isReference &&
                        !checked &&
                        selected.length >= maxReferences)
                    }
                    onChange={() => onPick(document)}
                  />
                  <span>
                    <strong>{document.title}</strong>
                    <small>
                      {self
                        ? 'Document being analyzed'
                        : document.version.analysisReady === false
                          ? 'Readable text unavailable'
                          : `Version ${document.version.number}`}
                    </small>
                  </span>
                </label>
              </li>
            )
          })}
        </ul>
      )}
      {documents.hasNextPage && (
        <Button
          variant="outline"
          disabled={disabled || documents.isFetchingNextPage}
          onClick={() => void documents.fetchNextPage()}
        >
          {documents.isFetchingNextPage ? 'Loading…' : 'Load more documents'}
        </Button>
      )}
    </div>
  )
}

export function PrivateSourcePicker({
  api,
  ownerId,
  disabled,
  selected,
  toggle,
}: {
  api: ApiClient
  ownerId: string
  disabled: boolean
  selected: readonly Choice[]
  toggle: (item: Choice) => void
}) {
  const sources = useInfiniteQuery({
    queryKey: ['analysis', ownerId, 'sources'],
    initialPageParam: undefined as string | undefined,
    queryFn: ({ pageParam, signal }) => api.sources(pageParam, signal),
    getNextPageParam: (page) => page.nextCursor ?? undefined,
    retry: false,
  })
  const rows = sources.data?.pages.flatMap((page) => page.sources) ?? []
  return (
    <div className="analysis-picker">
      {sources.isPending && <p role="status">Loading private sources…</p>}
      {sources.isError && (
        <div className="analysis-actions">
          <p role="alert">Private sources could not be loaded.</p>
          <Button variant="outline" onClick={() => void sources.refetch()}>
            Reload sources
          </Button>
        </div>
      )}
      {sources.isSuccess && !rows.length && (
        <p>
          Your private source collection is empty. You can compare another
          library document.
        </p>
      )}
      {rows.length > 0 && (
        <ul className="analysis-choices" aria-label="Indexed private sources">
          {rows.map((source) => {
            const title = source.provenance[0]?.title ?? 'Private source'
            const checked = selected.some((item) => item.id === source.id)
            return (
              <li key={source.id}>
                <label className="analysis-choice">
                  <input
                    type="checkbox"
                    checked={checked}
                    disabled={
                      disabled || (!checked && selected.length >= maxReferences)
                    }
                    onChange={() =>
                      toggle({ id: source.id, title, kind: 'source' })
                    }
                  />
                  <strong>{title}</strong>
                </label>
              </li>
            )
          })}
        </ul>
      )}
      {sources.hasNextPage && (
        <Button
          variant="outline"
          disabled={disabled || sources.isFetchingNextPage}
          onClick={() => void sources.fetchNextPage()}
        >
          {sources.isFetchingNextPage ? 'Loading…' : 'Load more sources'}
        </Button>
      )}
    </div>
  )
}

const minimumError = 'Enter a minimum match length from 5 to 50,000 words.'

function submissionError(error: unknown, connected: boolean) {
  if (error instanceof ApiError) {
    if (error.status === 422 && connected)
      return 'Check the selected references and copy an exact phrase outside quotations and the bibliography.'
    if (error.status === 404 || error.status === 422)
      return 'A selected document or source is unavailable. Check your selection and try again.'
    if (error.status === 429)
      return 'You have too many active analyses. Check your analysis history and try again later.'
    if (error.status === 503)
      return 'Analysis is temporarily unavailable. Your selection is still here.'
    if (error.code === 'API_UNREACHABLE')
      return 'The request could not be confirmed. Check analysis history before trying again.'
  }
  return 'The analysis could not be queued. Try again.'
}

export function NewAnalysis({
  api,
  ownerId,
  configuration,
  priorJobId,
}: {
  api: ApiClient
  ownerId: string
  configuration?: AnalysisConfiguration
  priorJobId?: string
}) {
  const [search] = useSearchParams()
  const presetId = search.get('documentId')
  const presetVersionId = search.get('versionId')
  const preset = useQuery({
    queryKey: presetVersionId
      ? [
          'documents',
          ownerId,
          'versions',
          presetId,
          'analysis-target',
          presetVersionId,
        ]
      : ['documents', ownerId, 'detail', presetId],
    queryFn: async ({ signal }) => {
      if (!presetVersionId) return api.document(presetId!, signal)
      const [document, version] = await Promise.all([
        api.document(presetId!, signal),
        api.documentVersion(presetId!, presetVersionId, signal),
      ])
      return { ...document, version }
    },
    enabled: Boolean(presetId),
    retry: false,
  })
  const [picked, setPicked] = useState<Submission | undefined>(
    configuration?.document,
  )
  const document = picked ?? preset.data
  const [changing, setChanging] = useState(false)
  const [referenceKind, setReferenceKind] = useState<'document' | 'source'>(
    'document',
  )
  const [references, setReferences] = useState<Choice[]>(
    configuration?.references ?? [],
  )
  const [excludedSources, setExcludedSources] = useState(
    configuration?.settings.excludedSourceIds ?? [],
  )
  const [error, setError] = useState('')
  const [phrase, setPhrase] = useState('')
  const [providers, setProviders] = useState<ProviderId[]>([])
  const [consent, setConsent] = useState(false)
  const available = useQuery({
    queryKey: ['analysis', ownerId, 'providers'],
    queryFn: ({ signal }) => api.analysisProviders(signal),
    retry: false,
  })
  const chosenProviders = providers.filter((provider) =>
    available.data?.providers.includes(provider),
  )
  const [matchTypes, setMatchTypes] = useState<AnalysisFilters['matchTypes']>(
    configuration?.settings.matchTypes ?? ['exact', 'near-exact'],
  )
  const [minimum, setMinimum] = useState(
    String(configuration?.settings.minimumMatchWords ?? 5),
  )
  const [excludeQuotations, setExcludeQuotations] = useState(
    configuration?.settings.excludeQuotations ?? false,
  )
  const [excludeBibliography, setExcludeBibliography] = useState(
    configuration?.settings.excludeBibliography ?? false,
  )
  const errorRef = useRef<HTMLParagraphElement>(null)
  const referencesHeading = useRef<HTMLHeadingElement>(null)
  const minimumRef = useRef<HTMLInputElement>(null)
  const client = useQueryClient()
  const navigate = useNavigate()
  const creation = useMutation({ mutationFn: api.startAnalysis })
  const busy = creation.isPending
  const visibleReferences = references.filter(
    (item) => item.id !== document?.version.id,
  )

  function toggle(item: Choice) {
    setError('')
    setReferences((current) =>
      current.some(({ id }) => id === item.id)
        ? current.filter(({ id }) => id !== item.id)
        : current.length < maxReferences
          ? [...current, item]
          : current,
    )
  }

  function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault()
    if (busy) return
    creation.reset()
    const minimumMatchWords = Number(minimum)
    if (!document || document.version.analysisReady === false) {
      setError('Choose a document with readable text.')
    } else if (!visibleReferences.length && !chosenProviders.length) {
      setError('Select at least one reference.')
    } else if (
      chosenProviders.length &&
      (!consent ||
        !/^\p{L}[\p{L}\p{M}]*(?: \p{L}[\p{L}\p{M}]*){2,11}$/u.test(
          phrase.trim(),
        ))
    ) {
      setError(
        'Enter and approve an exact phrase of three to twelve words from the submission.',
      )
    } else if (chosenProviders.length && visibleReferences.length > 15) {
      setError(
        'Select at most 15 private references when using connected discovery.',
      )
    } else if (!matchTypes.length) {
      setError('Select at least one match type.')
    } else if (
      !Number.isInteger(minimumMatchWords) ||
      minimumMatchWords < 5 ||
      minimumMatchWords > 50_000
    ) {
      setError(minimumError)
      minimumRef.current?.focus()
      return
    } else {
      setError('')
      creation.mutate(
        {
          documentId: document.id,
          versionId: document.version.id,
          sourceIds: visibleReferences
            .filter((item) => item.kind === 'source')
            .map((item) => item.id),
          referenceVersionIds: visibleReferences
            .filter((item) => item.kind === 'document')
            .map((item) => item.id),
          filters: {
            excludedSourceIds: excludedSources.filter((id) =>
              visibleReferences.some((item) => item.id === id),
            ),
            matchTypes,
            minimumMatchWords,
            excludeQuotations,
            excludeBibliography,
          },
          ...(chosenProviders.length
            ? {
                connected: {
                  consent: true,
                  phrase: phrase.trim(),
                  providers: chosenProviders,
                },
              }
            : {}),
        },
        {
          onSuccess(job) {
            client.setQueryData(['analysis', ownerId, 'job', job.jobId], job)
            void client.invalidateQueries({
              queryKey: ['analysis', ownerId, 'history'],
            })
            void navigate(`/analysis/${job.jobId}`)
          },
        },
      )
      return
    }
    errorRef.current?.focus()
  }

  return (
    <ContentPage
      title={priorJobId ? 'Run a new analysis' : 'New analysis'}
      description="Compare a document with references from your private workspace."
    >
      <Link to="/analysis" className="document-link">
        <ArrowLeft size={16} aria-hidden="true" /> Analysis history
      </Link>
      {priorJobId && configuration && (
        <Card className="document-card">
          <Link className="analysis-text-link" to={`/analysis/${priorJobId}`}>
            Previous analysis
          </Link>
          <p>
            Review or change the saved settings before queuing a separate run.
          </p>
          {configuration.unavailableSources > 0 && (
            <p>
              {configuration.unavailableSources} previously selected private
              sources are unavailable.
            </p>
          )}
          {configuration.connected && (
            <div>
              <p>
                Previous connected search used{' '}
                {configuration.connected.providers
                  .map((provider) => providerNames[provider])
                  .join(', ')}
                .
              </p>
              <p>
                Previous phrase: <q>{configuration.connected.phrase}</q>
              </p>
              <p>
                To search again, select the providers, enter a phrase, and give
                fresh consent.
              </p>
            </div>
          )}
        </Card>
      )}
      <form className="analysis-stack" noValidate onSubmit={submit}>
        <Card className="document-card">
          <div className="analysis-heading">
            <h2>Document to analyze</h2>
            <Link to="/documents/new" className="analysis-text-link">
              Add a document
            </Link>
          </div>
          {presetId && preset.isPending && !picked && (
            <p role="status">Loading selected document…</p>
          )}
          {preset.isError && !picked && (
            <p role="alert">
              The selected document is unavailable. Choose another document.
            </p>
          )}
          {document && (
            <div className="analysis-document">
              <FileText size={20} aria-hidden="true" />
              <div>
                <strong>{document.title}</strong>
                <p>Version {document.version.number}</p>
              </div>
              <Button
                variant="outline"
                disabled={busy}
                onClick={() => setChanging(!changing)}
              >
                {changing ? 'Hide documents' : 'Change document'}
              </Button>
            </div>
          )}
          {document?.version.analysisReady === false && (
            <p role="alert">This version has no readable text.</p>
          )}
          {(!document || changing) &&
            (!presetId || !preset.isPending || picked) && (
              <DocumentPicker
                api={api}
                ownerId={ownerId}
                kind="submission"
                disabled={busy}
                choice={document}
                selected={visibleReferences}
                onPick={(item) => {
                  setPicked(item)
                  setConsent(false)
                  setPhrase('')
                  setReferences((current) =>
                    current.filter((ref) => ref.id !== item.version.id),
                  )
                  // Arrow keys select a radio, so the list stays until it is hidden.
                  setChanging(true)
                  setError('')
                }}
              />
            )}
        </Card>
        <Card className="document-card">
          <div className="analysis-heading">
            <h2 ref={referencesHeading} tabIndex={-1}>
              References
            </h2>
            <p aria-live="polite">
              {visibleReferences.length} of {maxReferences} selected
            </p>
          </div>
          <fieldset
            className="upload-options"
            aria-label="Reference collection"
            disabled={busy}
          >
            <label>
              <input
                checked={referenceKind === 'document'}
                type="radio"
                name="collection"
                onChange={() => setReferenceKind('document')}
              />{' '}
              Library documents
            </label>
            <label>
              <input
                checked={referenceKind === 'source'}
                type="radio"
                name="collection"
                onChange={() => setReferenceKind('source')}
              />{' '}
              Private sources
            </label>
          </fieldset>
          {referenceKind === 'document' ? (
            <DocumentPicker
              api={api}
              ownerId={ownerId}
              kind="reference"
              disabled={busy}
              choice={document}
              selected={visibleReferences}
              onPick={(item) =>
                toggle({
                  title: item.title,
                  id: item.version.id,
                  kind: 'document',
                })
              }
            />
          ) : (
            <PrivateSourcePicker
              api={api}
              ownerId={ownerId}
              disabled={busy}
              selected={visibleReferences}
              toggle={toggle}
            />
          )}
          {visibleReferences.length > 0 && (
            <ul className="analysis-selected" aria-label="Selected references">
              {visibleReferences.map((item) => (
                <li key={item.id}>
                  <span>{item.title}</span>
                  {configuration && (
                    <label>
                      <input
                        type="checkbox"
                        disabled={busy}
                        checked={excludedSources.includes(item.id)}
                        onChange={(event) => {
                          setExcludedSources(
                            event.target.checked
                              ? [...excludedSources, item.id]
                              : excludedSources.filter((id) => id !== item.id),
                          )
                        }}
                        aria-label={`Exclude from score: ${item.title}`}
                      />{' '}
                      Exclude from score
                    </label>
                  )}
                  <Button
                    variant="outline"
                    className="analysis-remove"
                    disabled={busy}
                    aria-label={`Remove ${item.title}`}
                    onClick={() => {
                      toggle(item)
                      referencesHeading.current?.focus()
                    }}
                  >
                    <X size={16} aria-hidden="true" />
                  </Button>
                </li>
              ))}
            </ul>
          )}
        </Card>
        {Boolean(available.data?.providers.length) && (
          <Card className="document-card">
            <h2>Connected discovery</h2>
            <fieldset className="analysis-settings" disabled={busy}>
              <legend>Search providers</legend>
              {available.data?.providers.map((provider) => (
                <label key={provider}>
                  <input
                    type="checkbox"
                    checked={providers.includes(provider)}
                    onChange={(event) => {
                      setConsent(false)
                      setProviders((selected) =>
                        event.target.checked
                          ? [...selected, provider]
                          : selected.filter((id) => id !== provider),
                      )
                    }}
                  />{' '}
                  {providerNames[provider]}
                </label>
              ))}
              {chosenProviders.length > 0 && (
                <div className="document-fields">
                  <label htmlFor="discovery-phrase">Exact phrase to send</label>
                  <input
                    id="discovery-phrase"
                    maxLength={160}
                    value={phrase}
                    aria-describedby="discovery-phrase-help"
                    onChange={(event) => {
                      setPhrase(event.target.value)
                      setConsent(false)
                    }}
                  />
                  <p id="discovery-phrase-help">
                    Copy three to twelve words from the submission. Choose a
                    phrase without names or other personal information.
                  </p>
                  <label>
                    <input
                      type="checkbox"
                      checked={consent}
                      onChange={(event) => setConsent(event.target.checked)}
                    />{' '}
                    I approve sending this phrase to the selected providers.
                  </label>
                </div>
              )}
            </fieldset>
          </Card>
        )}
        <Card className="document-card">
          <h2>Scoring settings</h2>
          <fieldset className="analysis-settings" disabled={busy}>
            <legend>Match types</legend>
            {(
              [
                { value: 'exact', label: 'Exact matches' },
                { value: 'near-exact', label: 'Near-exact matches' },
              ] as const
            ).map(({ value, label }) => (
              <label key={value}>
                <input
                  type="checkbox"
                  checked={matchTypes.includes(value)}
                  onChange={(event) =>
                    setMatchTypes((current) =>
                      event.target.checked
                        ? [...current, value]
                        : current.filter((item) => item !== value),
                    )
                  }
                />{' '}
                {label}
              </label>
            ))}
            <label>
              <input
                type="checkbox"
                checked={excludeQuotations}
                onChange={(event) => setExcludeQuotations(event.target.checked)}
              />{' '}
              Exclude quotations
            </label>
            <label>
              <input
                type="checkbox"
                checked={excludeBibliography}
                onChange={(event) =>
                  setExcludeBibliography(event.target.checked)
                }
              />{' '}
              Exclude bibliography
            </label>
            <div className="document-fields">
              <label htmlFor="analysis-minimum">
                Minimum match length (words)
              </label>
              <input
                id="analysis-minimum"
                ref={minimumRef}
                type="number"
                min={5}
                max={50_000}
                step={1}
                value={minimum}
                aria-invalid={error === minimumError}
                aria-describedby={
                  error === minimumError ? 'analysis-error' : undefined
                }
                onChange={(event) => {
                  setMinimum(event.target.value)
                  if (error === minimumError) setError('')
                }}
              />
            </div>
          </fieldset>
        </Card>
        <div className="analysis-actions">
          <Button type="submit" disabled={busy}>
            <Play size={16} aria-hidden="true" />
            {busy ? 'Queuing…' : 'Queue analysis'}
          </Button>
          <p
            id="analysis-error"
            ref={errorRef}
            tabIndex={-1}
            role="alert"
            className="analysis-error"
          >
            {error ||
              (creation.isError
                ? submissionError(
                    creation.error,
                    Boolean(creation.variables?.connected),
                  )
                : '')}
          </p>
        </div>
      </form>
    </ContentPage>
  )
}

export function Reanalysis({
  api,
  ownerId,
}: {
  api: ApiClient
  ownerId: string
}) {
  const { jobId = '' } = useParams()
  const configuration = useQuery({
    queryKey: ['analysis', ownerId, 'configuration', jobId],
    queryFn: ({ signal }) => api.analysisConfiguration(jobId, signal),
    retry: false,
  })
  if (configuration.isSuccess)
    return (
      <NewAnalysis
        key={jobId}
        api={api}
        ownerId={ownerId}
        configuration={configuration.data}
        priorJobId={jobId}
      />
    )
  return (
    <ContentPage title="Run a new analysis">
      {configuration.isPending ? (
        <p role="status">Loading the previous configuration…</p>
      ) : (
        <Card className="document-card">
          <p role="alert">The previous configuration could not be loaded.</p>
          <Button
            variant="outline"
            onClick={() => void configuration.refetch()}
          >
            Retry configuration
          </Button>
          <Link className="analysis-text-link" to="/analysis">
            Back to analyses
          </Link>
        </Card>
      )}
    </ContentPage>
  )
}
