import { useEffect, useRef, useState, type FormEvent } from 'react'
import { Link, useNavigate } from 'react-router'
import { useQueryClient } from '@tanstack/react-query'
import { FileUp, Upload } from 'lucide-react'
import { Button, Card, buttonClasses } from '@textora/ui'
import { ApiError, type ApiClient, type UploadInput } from './api'
import { ContentPage } from './AppShell'
import { BatchUpload } from './BatchUpload'

const maxBytes = 10 * 1024 * 1024

function fileError(file: File) {
  if (!/\.(pdf|docx|txt)$/i.test(file.name))
    return 'Choose a PDF, DOCX, or TXT file.'
  if (!file.size) return 'Choose a file that contains data.'
  if (file.size > maxBytes) return 'Choose a file of 10 MiB or less.'
  return ''
}

function uploadError(error: unknown) {
  if (error instanceof ApiError) {
    if (error.status === 401)
      return 'Your session ended. Sign in before trying again.'
    if (error.status === 409)
      return 'Your account has reached its storage or document limit. Delete documents you no longer need, then try again.'
    if (error.status === 413)
      return 'The document exceeds the file size, text, or page limit.'
    if (error.status === 415 || error.status === 422)
      return 'Textora could not read this format. Check that the document is a valid PDF, DOCX, or text file.'
    if (error.status === 400)
      return 'Check the document title and file, then try again.'
    if (error.status === 503)
      return 'Document processing is temporarily unavailable. Try again shortly.'
  }
  return 'The upload could not be confirmed. Check your library before trying again.'
}

const pasteError = 'Enter a title and some text.'

export function UploadPage({
  api,
  ownerId,
}: {
  api: ApiClient
  ownerId: string
}) {
  const navigate = useNavigate()
  const client = useQueryClient()
  const [mode, setMode] = useState<'file' | 'paste'>('file')
  const [file, setFile] = useState<File>()
  const [title, setTitle] = useState('')
  const [text, setText] = useState('')
  const [dragging, setDragging] = useState(false)
  const [progress, setProgress] = useState<number | null>(null)
  const [pending, setPending] = useState(false)
  const [error, setError] = useState('')
  const input = useRef<HTMLInputElement>(null)
  const titleInput = useRef<HTMLInputElement>(null)
  const textInput = useRef<HTMLTextAreaElement>(null)
  const request = useRef<AbortController | null>(null)

  useEffect(() => () => request.current?.abort(), [])

  function choose(files: FileList | null) {
    const selected = files?.[0]
    if (files && files.length > 1) {
      setFile(undefined)
      setError('Choose one file per upload.')
      return
    }
    if (!selected) return
    const problem = fileError(selected)
    setError(problem)
    setFile(problem ? undefined : selected)
  }

  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault()
    if (request.current) return
    let payload: UploadInput
    if (mode === 'file') {
      if (!file) {
        setError('Choose a file to upload.')
        input.current?.focus()
        return
      }
      payload = { file }
    } else {
      if (!title.trim() || !text.trim()) {
        setError(pasteError)
        ;(title.trim() ? textInput : titleInput).current?.focus()
        return
      }
      if (new TextEncoder().encode(text).byteLength > maxBytes) {
        setError('Use 10 MiB of text or less.')
        return
      }
      payload = { title: title.trim(), text }
    }
    const controller = new AbortController()
    request.current = controller
    setError('')
    setProgress(null)
    setPending(true)
    try {
      const document = await api.uploadDocument(
        payload,
        setProgress,
        controller.signal,
      )
      if (controller.signal.aborted) return
      void client.invalidateQueries({ queryKey: ['documents', ownerId] })
      void navigate(`/documents/${document.id}`, { state: { uploaded: true } })
    } catch (failure) {
      if (!controller.signal.aborted) setError(uploadError(failure))
    } finally {
      request.current = null
      if (!controller.signal.aborted) setPending(false)
    }
  }

  return (
    <ContentPage
      title="Add a document"
      description="Upload a file or paste text into your private library."
    >
      <Card className="document-card">
        <form
          className="document-form"
          noValidate
          onSubmit={(event) => void submit(event)}
        >
          <fieldset disabled={pending}>
            <legend>Input method</legend>
            <div className="upload-options">
              <label>
                <input
                  type="radio"
                  name="method"
                  checked={mode === 'file'}
                  onChange={() => {
                    setMode('file')
                    setError('')
                  }}
                />{' '}
                Upload a file
              </label>
              <label>
                <input
                  type="radio"
                  name="method"
                  checked={mode === 'paste'}
                  onChange={() => {
                    setMode('paste')
                    setError('')
                  }}
                />{' '}
                Paste text
              </label>
            </div>
            {mode === 'file' ? (
              <div
                className="upload-drop"
                data-active={dragging}
                onDragOver={(event) => {
                  event.preventDefault()
                  if (!pending) setDragging(true)
                }}
                onDragLeave={() => setDragging(false)}
                onDrop={(event) => {
                  event.preventDefault()
                  setDragging(false)
                  if (!pending) choose(event.dataTransfer.files)
                }}
              >
                <FileUp size={28} aria-hidden="true" />
                <div className="file-picker">
                  <input
                    ref={input}
                    id="document-file"
                    className="sr-only"
                    type="file"
                    accept=".pdf,.docx,.txt"
                    aria-invalid={Boolean(error) && !file}
                    aria-describedby={`file-hint${file ? ' selected-file' : ''}${error ? ' upload-error' : ''}`}
                    onChange={(event) => {
                      choose(event.currentTarget.files)
                      event.currentTarget.value = ''
                    }}
                  />
                  <label
                    htmlFor="document-file"
                    className={buttonClasses('outline')}
                  >
                    Choose a file
                  </label>
                </div>
                <p id="file-hint">
                  You can also drop a PDF, DOCX, or TXT file here. Maximum 10
                  MiB.
                </p>
                {file && (
                  <p role="status" className="selected-file" id="selected-file">
                    Selected {file.name}
                  </p>
                )}
              </div>
            ) : (
              <div className="document-fields">
                <label htmlFor="paste-title">Title</label>
                <input
                  id="paste-title"
                  ref={titleInput}
                  aria-invalid={error === pasteError && !title.trim()}
                  aria-describedby={error ? 'upload-error' : undefined}
                  required
                  maxLength={255}
                  value={title}
                  onChange={(event) => setTitle(event.target.value)}
                />
                <label htmlFor="paste-text">Document text</label>
                <textarea
                  id="paste-text"
                  ref={textInput}
                  aria-invalid={error === pasteError && !text.trim()}
                  aria-describedby={error ? 'upload-error' : undefined}
                  required
                  rows={8}
                  value={text}
                  onChange={(event) => setText(event.target.value)}
                />
              </div>
            )}
          </fieldset>
          {error && (
            <p id="upload-error" role="alert" className="auth-error">
              {error}
            </p>
          )}
          <Button type="submit" disabled={pending}>
            <Upload size={16} aria-hidden="true" /> Add document
          </Button>
          {pending && (
            <div className="upload-progress">
              <progress
                aria-label="Upload progress"
                max={100}
                value={progress ?? undefined}
              />
              <p role="status">
                {progress === 100
                  ? 'Extracting text and saving…'
                  : 'Uploading document…'}
              </p>
            </div>
          )}
        </form>
      </Card>
      <details className="organization-panel">
        <summary>Upload multiple files</summary>
        <BatchUpload api={api} ownerId={ownerId} />
      </details>
      <Link className="document-link" to="/documents">
        Back to library
      </Link>
    </ContentPage>
  )
}
