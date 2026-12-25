import { useEffect, useRef, useState, type FormEvent } from 'react'
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { Button } from '@textora/ui'
import {
  ApiError,
  type ApiClient,
  type DocumentRecord,
  type LibraryFilters,
  type LibraryLabel,
} from './api'

type Props = { api: ApiClient; ownerId: string }

function useDirectory({ api, ownerId }: Props) {
  return useQuery({
    queryKey: ['documents', ownerId, 'labels'],
    queryFn: ({ signal }) => api.libraryLabels(signal),
    retry: false,
  })
}

function DirectoryStatus({
  directory,
}: {
  directory: ReturnType<typeof useDirectory>
}) {
  if (directory.isPending) return <p role="status">Loading folders and tags…</p>
  if (!directory.isError) return null
  return (
    <div className="analysis-actions">
      <p role="alert">Folders and tags could not be loaded.</p>
      <Button variant="outline" onClick={() => void directory.refetch()}>
        Retry
      </Button>
    </div>
  )
}

export function LibraryOrganization({
  api,
  ownerId,
  filters,
  onChange,
}: Props & {
  filters: LibraryFilters
  onChange: (filters: LibraryFilters) => void
}) {
  const directory = useDirectory({ api, ownerId })
  const client = useQueryClient()
  const [kind, setKind] = useState<LibraryLabel['kind']>('folder')
  const [name, setName] = useState('')
  const [editing, setEditing] = useState<LibraryLabel>()
  const [confirming, setConfirming] = useState<LibraryLabel>()
  const [notice, setNotice] = useState('')
  const nameInput = useRef<HTMLInputElement>(null)
  const keepButton = useRef<HTMLButtonElement>(null)
  const write = useMutation({
    mutationFn: async (remove: boolean) => {
      if (remove && confirming) await api.deleteLibraryLabel(confirming.id)
      else
        await api.saveLibraryLabel(
          { kind: editing?.kind ?? kind, name },
          editing?.id,
        )
    },
    onSuccess: async (_result, remove) => {
      if (remove && confirming) {
        onChange({
          ...filters,
          folder: filters.folder === confirming.id ? undefined : filters.folder,
          tag: filters.tag === confirming.id ? undefined : filters.tag,
        })
      }
      setNotice(remove ? 'Label removed.' : 'Label saved.')
      setConfirming(undefined)
      setEditing(undefined)
      setName('')
      await client.invalidateQueries({ queryKey: ['documents', ownerId] })
    },
  })
  const labels = directory.data ?? []

  // These actions replace or disable the button that had focus.
  useEffect(() => {
    if (confirming) keepButton.current?.focus()
  }, [confirming])
  useEffect(() => {
    if (editing || write.isSuccess) nameInput.current?.focus()
  }, [editing, write.isSuccess])

  function submit(event: FormEvent) {
    event.preventDefault()
    setNotice('')
    if (name.trim()) write.mutate(false)
  }

  return (
    <div className="organization-body">
      <div className="organization-controls">
        <label>
          Folder
          <select
            value={filters.folder ?? ''}
            onChange={(event) =>
              onChange({ ...filters, folder: event.target.value || undefined })
            }
          >
            <option value="">All folders</option>
            <option value="unfiled">Unfiled</option>
            {labels
              .filter((label) => label.kind === 'folder')
              .map(({ id, name }) => (
                <option key={id} value={id}>
                  {name}
                </option>
              ))}
          </select>
        </label>
        <label>
          Tag
          <select
            value={filters.tag ?? ''}
            onChange={(event) =>
              onChange({ ...filters, tag: event.target.value || undefined })
            }
          >
            <option value="">All tags</option>
            {labels
              .filter((label) => label.kind === 'tag')
              .map(({ id, name }) => (
                <option key={id} value={id}>
                  {name}
                </option>
              ))}
          </select>
        </label>
        <label>
          Sort by
          <select
            value={filters.sort ?? 'newest'}
            onChange={(event) =>
              onChange({
                ...filters,
                sort: event.target.value as LibraryFilters['sort'],
              })
            }
          >
            <option value="newest">Newest first</option>
            <option value="oldest">Oldest first</option>
            <option value="title">Title A–Z</option>
          </select>
        </label>
      </div>
      <DirectoryStatus directory={directory} />
      {directory.isSuccess && (
        <>
          <form className="organization-controls" onSubmit={submit}>
            {!editing && (
              <label>
                Label type
                <select
                  value={kind}
                  disabled={write.isPending}
                  onChange={(event) =>
                    setKind(event.target.value === 'folder' ? 'folder' : 'tag')
                  }
                >
                  <option value="folder">Folder</option>
                  <option value="tag">Tag</option>
                </select>
              </label>
            )}
            <label>
              {editing ? `Rename ${editing.kind}` : 'Label name'}
              <input
                ref={nameInput}
                maxLength={80}
                required
                value={name}
                disabled={write.isPending}
                onChange={(event) => setName(event.target.value)}
              />
            </label>
            <Button
              type="submit"
              disabled={write.isPending || !name.trim() || !!confirming}
            >
              {editing ? 'Save name' : 'Create label'}
            </Button>
            {editing && (
              <Button
                variant="outline"
                disabled={write.isPending}
                onClick={() => {
                  setEditing(undefined)
                  setName('')
                  write.reset()
                  nameInput.current?.focus()
                }}
              >
                Cancel rename
              </Button>
            )}
          </form>
          {!!labels.length && (
            <ul className="organization-labels" aria-label="Folders and tags">
              {labels.map((label) => (
                <li key={label.id}>
                  <span>
                    <strong>{label.name}</strong> · {label.kind}
                  </span>
                  <Button
                    variant="outline"
                    disabled={write.isPending || !!confirming}
                    aria-label={`Rename ${label.name}`}
                    onClick={() => {
                      setEditing(label)
                      setName(label.name)
                      setNotice('')
                      write.reset()
                    }}
                  >
                    Rename
                  </Button>
                  <Button
                    variant="outline"
                    disabled={write.isPending || !!confirming}
                    aria-label={`Remove ${label.name}`}
                    onClick={() => {
                      setConfirming(label)
                      setNotice('')
                      write.reset()
                    }}
                  >
                    Remove
                  </Button>
                </li>
              ))}
            </ul>
          )}
          {confirming && (
            <div className="organization-body">
              <p>
                Remove “{confirming.name}” from the library and its documents?
              </p>
              <div className="analysis-actions">
                <Button
                  disabled={write.isPending}
                  onClick={() => write.mutate(true)}
                >
                  Remove label
                </Button>
                <Button
                  ref={keepButton}
                  variant="outline"
                  disabled={write.isPending}
                  onClick={() => {
                    setConfirming(undefined)
                    write.reset()
                  }}
                >
                  Keep label
                </Button>
              </div>
            </div>
          )}
        </>
      )}
      {notice && <p role="status">{notice}</p>}
      {write.isError && (
        <p role="alert">
          {write.error instanceof ApiError && write.error.status === 409
            ? 'A label of this type already uses that name.'
            : write.error instanceof ApiError && write.error.status === 429
              ? 'The library has reached its 200-label limit.'
              : 'The label could not be saved. Try again.'}
        </p>
      )}
    </div>
  )
}

export function DocumentOrganization({
  api,
  ownerId,
  document,
}: Props & { document: DocumentRecord }) {
  const directory = useDirectory({ api, ownerId })
  const client = useQueryClient()
  const existing = document.labels?.map(({ label }) => label) ?? []
  const [folder, setFolder] = useState(
    existing.find((label) => label.kind === 'folder')?.id ?? '',
  )
  const [tags, setTags] = useState(
    existing.filter((label) => label.kind === 'tag').map(({ id }) => id),
  )
  const labels = directory.data ?? []
  const save = useMutation({
    mutationFn: () => api.setDocumentLabels(document.id, folder || null, tags),
    onSuccess: () =>
      client.invalidateQueries({ queryKey: ['documents', ownerId] }),
  })
  return (
    <div className="organization-body">
      <DirectoryStatus directory={directory} />
      {directory.isSuccess && (
        <form
          className="organization-body"
          onSubmit={(event) => {
            event.preventDefault()
            save.mutate()
          }}
        >
          <label>
            Document folder
            <select
              value={folder}
              disabled={save.isPending}
              onChange={(event) => {
                setFolder(event.target.value)
                save.reset()
              }}
            >
              <option value="">Unfiled</option>
              {labels
                .filter((label) => label.kind === 'folder')
                .map(({ id, name }) => (
                  <option key={id} value={id}>
                    {name}
                  </option>
                ))}
            </select>
          </label>
          {labels.some((label) => label.kind === 'tag') && (
            <fieldset>
              <legend>Document tags</legend>
              <div className="organization-controls">
                {labels
                  .filter((label) => label.kind === 'tag')
                  .map(({ id, name }) => (
                    <label className="organization-check" key={id}>
                      <input
                        type="checkbox"
                        checked={tags.includes(id)}
                        disabled={
                          save.isPending ||
                          (!tags.includes(id) && tags.length >= 10)
                        }
                        onChange={(event) => {
                          setTags(
                            event.target.checked
                              ? [...tags, id]
                              : tags.filter((tag) => tag !== id),
                          )
                          save.reset()
                        }}
                      />{' '}
                      {name}
                    </label>
                  ))}
              </div>
            </fieldset>
          )}
          {!labels.length && (
            <p>Create folders and tags from the document library.</p>
          )}
          <div>
            <Button type="submit" disabled={save.isPending}>
              Save organization
            </Button>
          </div>
        </form>
      )}
      {save.isSuccess && <p role="status">Document organization saved.</p>}
      {save.isError && (
        <p role="alert">
          The document or one of its labels is unavailable. Close this panel and
          try again.
        </p>
      )}
    </div>
  )
}
