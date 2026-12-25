import { useEffect, useRef, useState, type FormEvent } from 'react'
import { useQueryClient } from '@tanstack/react-query'
import { Link } from 'react-router'
import { Button } from '@textora/ui'
import { ApiError, type ApiClient } from './api'
import type { UploadOutcome } from './batch-upload-api'

const reasons = {
  400: 'Invalid filename.',
  409: 'Your account has no room for this file.',
  413: 'The file exceeds a size, text, or page limit.',
  415: 'Unsupported file format.',
  422: 'The file could not be read.',
  503: 'Processing was unavailable for this file.',
} as const

export function BatchUpload({
  api,
  ownerId,
}: {
  api: ApiClient
  ownerId: string
}) {
  const client = useQueryClient()
  const request = useRef<AbortController | undefined>(undefined)
  const [files, setFiles] = useState<File[]>([])
  const [results, setResults] = useState<UploadOutcome[]>([])
  const [error, setError] = useState('')
  const [pending, setPending] = useState(false)
  useEffect(() => () => request.current?.abort(), [])

  async function submit(event: FormEvent) {
    event.preventDefault()
    if (!files.length || request.current) return
    if (
      files.length > 5 ||
      files.reduce((total, file) => total + file.size, 0) >= 24 * 1024 * 1024
    ) {
      setError('Choose up to 5 files with a combined size under 24 MiB.')
      return
    }
    const controller = new AbortController()
    request.current = controller
    setPending(true)
    setError('')
    setResults([])
    try {
      setResults(await api.uploadBatch(files, controller.signal))
      void client.invalidateQueries({ queryKey: ['documents', ownerId] })
      void client.invalidateQueries({ queryKey: ['dashboard', ownerId] })
    } catch (error) {
      if (!controller.signal.aborted)
        setError(
          error instanceof ApiError && error.status === 413
            ? 'The selection exceeds the batch limit. Choose fewer or smaller files.'
            : 'The batch could not be confirmed. Check your library before trying again.',
        )
    } finally {
      request.current = undefined
      if (!controller.signal.aborted) setPending(false)
    }
  }

  return (
    <form
      className="organization-body"
      onSubmit={(event) => void submit(event)}
    >
      <label>
        Choose files
        <input
          type="file"
          multiple
          accept=".pdf,.docx,.txt"
          disabled={pending}
          aria-describedby="batch-upload-limits"
          onChange={(event) => {
            setFiles(Array.from(event.target.files ?? []))
            setResults([])
            setError('')
          }}
        />
      </label>
      <p id="batch-upload-limits">
        Choose up to 5 PDF, DOCX, or TXT files. Each file can be up to 10 MiB,
        with under 24 MiB per batch.
      </p>
      <div>
        <Button
          type="submit"
          disabled={pending || !files.length || !!results.length}
        >
          Upload files
        </Button>
      </div>
      {pending && <p role="status">Uploading and extracting text…</p>}
      {results.length > 0 && (
        <p role="status">
          {results.filter((item) => item.status === 'saved').length} of{' '}
          {files.length} files saved.
        </p>
      )}
      {!!files.length && (
        <ul className="batch-outcomes" aria-label="Upload files and outcomes">
          {files.map((file, index) => {
            const item = results[index]
            return (
              <li key={index}>
                <strong>{file.name}</strong>
                {item?.status === 'rejected' ? (
                  <p>{reasons[item.reason]}</p>
                ) : item ? (
                  <Link
                    className="analysis-text-link"
                    to={`/documents/${item.documentId}`}
                  >
                    {item.status === 'saved'
                      ? 'Open saved document'
                      : 'Open matching file from this batch'}
                  </Link>
                ) : (
                  <p>{pending ? 'Processing batch' : 'Ready to upload'}</p>
                )}
              </li>
            )
          })}
        </ul>
      )}
      {error && <p role="alert">{error}</p>}
    </form>
  )
}
