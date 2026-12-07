import { z } from 'zod'
import { normalizeApiBase } from './api-base'

const readinessSchema = z.object({ status: z.literal('ready') })
const accountSchema = z.object({
  user: z.object({ id: z.uuid(), email: z.email() }),
})
const errorSchema = z.object({
  error: z.object({ code: z.string(), requestId: z.uuid() }),
})
const documentSchema = z.object({
  id: z.uuid(),
  title: z.string(),
  createdAt: z.iso.datetime(),
  version: z.object({
    id: z.uuid(),
    number: z.number().int().positive(),
    mediaType: z.string(),
    sizeBytes: z.number().int().positive(),
    createdAt: z.iso.datetime(),
  }),
})
const documentResponse = z.object({ document: documentSchema })
const libraryResponse = z.object({
  documents: z.array(documentSchema),
  nextCursor: z.string().nullable(),
})
const previewResponse = z.object({
  preview: z.discriminatedUnion('status', [
    z.object({
      status: z.literal('ready'),
      text: z.string(),
      pages: z.array(z.tuple([z.number().int(), z.number().int()])),
      statistics: z.object({
        words: z.number().int(),
        characters: z.number().int(),
      }),
    }),
    z.object({ status: z.literal('no_text'), pageCount: z.number().int() }),
    z.object({ status: z.enum(['encrypted', 'empty', 'unavailable']) }),
  ]),
})

export type DocumentRecord = z.infer<typeof documentSchema>
export type UploadInput = { file: File } | { title: string; text: string }

export type Account = z.infer<typeof accountSchema>['user']
export type Credentials = { email: string; password: string }

export class ApiError extends Error {
  constructor(
    readonly code: string,
    readonly status?: number,
    readonly requestId?: string,
  ) {
    super(code)
  }
}

export function createApiClient(
  base?: string,
  fetcher: typeof fetch = globalThis.fetch,
) {
  const apiBase = normalizeApiBase(base)

  async function request(
    path: string,
    { signal, headers, ...options }: RequestInit = {},
  ) {
    const timeout = AbortSignal.timeout(8000)
    let response: Response
    try {
      response = await fetcher(`${apiBase}${path}`, {
        ...options,
        headers: { Accept: 'application/json', ...headers },
        credentials: 'same-origin',
        redirect: 'error',
        signal: signal ? AbortSignal.any([signal, timeout]) : timeout,
      })
    } catch (error) {
      if (signal?.aborted) throw error
      throw new ApiError('API_UNREACHABLE')
    }

    if (!response.ok) {
      const result = errorSchema.safeParse(await readJson(response))
      throw new ApiError(
        result.success ? result.data.error.code : 'API_ERROR',
        response.status,
        result.success ? result.data.error.requestId : undefined,
      )
    }
    return response
  }

  function sendCredentials(action: 'register' | 'login', values: Credentials) {
    return request(`/v1/auth/${action}`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(values),
    })
  }

  const documentsPath = '/v1/documents'
  function documentPath(id: string, versionId?: string) {
    const path = `${documentsPath}/${encodeURIComponent(id)}`
    return versionId
      ? `${path}/versions/${encodeURIComponent(versionId)}`
      : path
  }

  return {
    async readiness(signal?: AbortSignal) {
      return parse(await request('/health/ready', { signal }), readinessSchema)
    },
    async session(signal?: AbortSignal) {
      try {
        const response = await request('/v1/auth/me', {
          signal,
          cache: 'no-store',
        })
        return (await parse(response, accountSchema)).user
      } catch (error) {
        if (error instanceof ApiError && error.status === 401) return null
        throw error
      }
    },
    async register(values: Credentials) {
      expectStatus(await sendCredentials('register', values), 202)
    },
    async signIn(values: Credentials) {
      return (
        await parse(await sendCredentials('login', values), accountSchema)
      ).user
    },
    async signOut() {
      expectStatus(await request('/v1/auth/logout', { method: 'POST' }), 204)
    },
    async documents(query: string, cursor?: string, signal?: AbortSignal) {
      const parameters = new URLSearchParams({ q: query })
      if (cursor) parameters.set('cursor', cursor)
      return parse(
        await request(`${documentsPath}?${parameters}`, { signal }),
        libraryResponse,
      )
    },
    async document(id: string, signal?: AbortSignal) {
      return (
        await parse(
          await request(documentPath(id), { signal }),
          documentResponse,
        )
      ).document
    },
    async preview(id: string, versionId: string, signal?: AbortSignal) {
      return (
        await parse(
          await request(`${documentPath(id, versionId)}/preview`, { signal }),
          previewResponse,
        )
      ).preview
    },
    async renameDocument(id: string, title: string) {
      const response = await request(documentPath(id), {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ title }),
      })
      return (await parse(response, documentResponse)).document
    },
    async deleteDocument(id: string) {
      expectStatus(await request(documentPath(id), { method: 'DELETE' }), 204)
    },
    documentDownload(id: string, versionId: string) {
      return `${apiBase}${documentPath(id, versionId)}/content`
    },
    uploadDocument(
      input: UploadInput,
      progress: (percentage: number | null) => void,
      signal: AbortSignal,
    ) {
      return upload(`${apiBase}${documentsPath}`, input, progress, signal)
    },
  }
}

function upload(
  path: string,
  input: UploadInput,
  progress: (percentage: number | null) => void,
  signal: AbortSignal,
) {
  return new Promise<DocumentRecord>((resolve, reject) => {
    if (signal.aborted) {
      reject(signal.reason)
      return
    }
    const xhr = new XMLHttpRequest()
    const abort = () => xhr.abort()
    xhr.upload.addEventListener('progress', (event) =>
      progress(
        event.lengthComputable
          ? Math.floor((event.loaded * 100) / event.total)
          : null,
      ),
    )
    xhr.upload.addEventListener('load', () => progress(100))
    xhr.addEventListener('loadend', () =>
      signal.removeEventListener('abort', abort),
    )
    xhr.addEventListener('abort', () => reject(signal.reason))
    xhr.addEventListener('timeout', () =>
      reject(new ApiError('API_UNREACHABLE')),
    )
    xhr.addEventListener('error', () => reject(new ApiError('API_UNREACHABLE')))
    xhr.addEventListener('load', () => {
      if (xhr.status !== 201) {
        const error = errorSchema.safeParse(xhr.response)
        reject(
          new ApiError(
            error.success ? error.data.error.code : 'API_ERROR',
            xhr.status,
            error.success ? error.data.error.requestId : undefined,
          ),
        )
        return
      }
      const result = documentResponse.safeParse(xhr.response)
      if (result.success) resolve(result.data.document)
      else reject(new ApiError('INVALID_RESPONSE', xhr.status))
    })
    xhr.open('POST', path)
    xhr.timeout = 65_000
    xhr.responseType = 'json'
    xhr.setRequestHeader('Accept', 'application/json')
    signal.addEventListener('abort', abort, { once: true })
    if ('file' in input) {
      const form = new FormData()
      form.append('file', input.file)
      xhr.send(form)
    } else {
      xhr.setRequestHeader('Content-Type', 'application/json')
      xhr.send(JSON.stringify(input))
    }
  })
}

function readJson(response: Response): Promise<unknown> {
  return response.json().catch(() => null)
}

async function parse<Schema extends z.ZodType>(
  response: Response,
  schema: Schema,
) {
  const result = schema.safeParse(await readJson(response))
  if (!result.success) throw new ApiError('INVALID_RESPONSE', response.status)
  return result.data
}

function expectStatus(response: Response, expected: number) {
  if (response.status !== expected) {
    throw new ApiError('INVALID_RESPONSE', response.status)
  }
}

export type ApiClient = ReturnType<typeof createApiClient>
