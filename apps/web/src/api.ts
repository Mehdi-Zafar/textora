import { z } from 'zod'
import {
  analysisConfiguration,
  analysisHistory,
  analysisJob,
  providerOptions,
  reportComparison,
  reportOverview,
  selectableSources,
  semanticCandidates,
  type AnalysisFilters,
  type AnalysisSelection,
} from './analysis-api'
import type { BatchSelection } from './batch-analysis-api'
import { normalizeApiBase } from './api-base'

const readinessSchema = z.object({ status: z.literal('ready') })
const accountSchema = z.object({
  user: z.object({
    id: z.uuid(),
    email: z.email(),
    deletionPending: z.literal(true).optional(),
    admin: z.literal(true).optional(),
  }),
})
const errorSchema = z.object({
  error: z.object({ code: z.string(), requestId: z.uuid() }),
})
const libraryLabel = z.object({
  id: z.uuid(),
  name: z.string(),
  kind: z.enum(['folder', 'tag']),
})
export type LibraryLabel = z.infer<typeof libraryLabel>
export type LibraryFilters = {
  folder?: string
  tag?: string
  sort?: 'newest' | 'oldest' | 'title'
}
const versionSchema = z.object({
  id: z.uuid(),
  number: z.number().int().positive(),
  mediaType: z.string(),
  sizeBytes: z.number().int().positive(),
  createdAt: z.iso.datetime(),
  analysisReady: z.boolean().optional(),
})
const versionResponse = z.object({ version: versionSchema })
const versionPage = z.object({
  versions: z.array(versionSchema).max(25),
  nextCursor: z.number().int().positive().nullable(),
})
const documentSchema = z.object({
  id: z.uuid(),
  title: z.string(),
  createdAt: z.iso.datetime(),
  labels: z.array(z.object({ label: libraryLabel })).optional(),
  version: versionSchema,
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
export type DocumentVersion = z.infer<typeof versionSchema>
export type UploadInput = { file: File } | { title: string; text: string }

export type Account = z.infer<typeof accountSchema>['user']
export type Credentials = { email: string; password: string }
export type ReportFormat = 'pdf' | 'csv' | 'json' | 'html' | 'print'
const reportContentTypes: Record<ReportFormat, string> = {
  pdf: 'application/pdf',
  csv: 'text/csv',
  json: 'application/json',
  html: 'text/html',
  print: 'text/html',
}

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
    timeoutMs = 8000,
  ) {
    const timeout = AbortSignal.timeout(timeoutMs)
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

  function jsonRequest(method: string, value: unknown, signal?: AbortSignal) {
    return {
      method,
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(value),
      signal,
    }
  }

  const documentsPath = '/v1/documents'
  const accountPath = '/v1/auth/account'
  const jobsPath = '/v1/analysis-jobs'
  const jobPath = (id: string) => `${jobsPath}/${encodeURIComponent(id)}`
  const cursorQuery = (cursor?: string) =>
    cursor ? `?${new URLSearchParams({ cursor })}` : ''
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
    async dashboard(signal?: AbortSignal) {
      const { dashboard } = await import('./dashboard-api')
      return parse(
        await request('/v1/dashboard', { signal, cache: 'no-store' }),
        dashboard,
      )
    },
    async administrationHealth(signal?: AbortSignal) {
      const { administrationHealth } = await import('./admin-api')
      return parse(
        await request('/v1/admin/health', { signal, cache: 'no-store' }),
        administrationHealth,
      )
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
    async resetPassword(
      email: string,
      recoveryCode: string,
      newPassword: string,
    ) {
      expectStatus(
        await request(
          '/v1/auth/reset-password',
          jsonRequest('POST', { email, recoveryCode, newPassword }),
        ),
        204,
      )
    },
    async accountSettings(signal?: AbortSignal) {
      const { accountSettings } = await import('./account-api')
      return parse(
        await request(`${accountPath}/settings`, { signal }),
        accountSettings,
      )
    },
    async accountUsage(signal?: AbortSignal) {
      const { accountUsage } = await import('./account-api')
      return parse(
        await request(`${accountPath}/usage`, { signal }),
        accountUsage,
      )
    },
    async updateAccount(displayName: string, analysisNotifications: boolean) {
      const { accountSettings } = await import('./account-api')
      return parse(
        await request(
          `${accountPath}/settings`,
          jsonRequest('PATCH', { displayName, analysisNotifications }),
        ),
        accountSettings,
      )
    },
    async changePassword(password: string, newPassword: string) {
      expectStatus(
        await request(
          `${accountPath}/password`,
          jsonRequest('POST', { password, newPassword }),
        ),
        204,
      )
    },
    async createRecoveryCode(password: string) {
      const { recoveryResponse } = await import('./account-api')
      return parse(
        await request(
          `${accountPath}/recovery-code`,
          jsonRequest('POST', { password }),
        ),
        recoveryResponse,
      )
    },
    accountExport() {
      return `${apiBase}${accountPath}/export`
    },
    async deleteAccount(password: string, confirmation: string) {
      expectStatus(
        await request(
          accountPath,
          jsonRequest('DELETE', { password, confirmation }),
          60_000,
        ),
        204,
      )
    },
    async notifications(signal?: AbortSignal) {
      const { notifications } = await import('./account-api')
      return parse(
        await request(`${accountPath}/notifications`, { signal }),
        notifications,
      )
    },
    async readNotifications(through: string) {
      expectStatus(
        await request(
          `${accountPath}/notifications/read`,
          jsonRequest('POST', { through }),
        ),
        204,
      )
    },
    async sources(cursor?: string, signal?: AbortSignal) {
      return parse(
        await request(`/v1/sources${cursorQuery(cursor)}`, { signal }),
        selectableSources,
      )
    },
    async analysisHistory(
      cursor?: string,
      signal?: AbortSignal,
      documentId?: string,
      versionId?: string,
    ) {
      const query = new URLSearchParams()
      if (cursor) query.set('cursor', cursor)
      if (documentId) query.set('documentId', documentId)
      if (versionId) query.set('versionId', versionId)
      return parse(
        await request(`${jobsPath}${query.size ? '?' + query : ''}`, {
          signal,
        }),
        analysisHistory,
      )
    },
    async analysisConfiguration(id: string, signal?: AbortSignal) {
      return parse(
        await request(`${jobPath(id)}/configuration`, { signal }),
        analysisConfiguration,
      )
    },
    async startAnalysisBatch(selection: BatchSelection) {
      const { batchAccepted } = await import('./batch-analysis-api')
      const response = await request(`${jobsPath}/batches`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(selection),
      })
      expectStatus(response, 202)
      return parse(response, batchAccepted)
    },
    async analysisBatches(signal?: AbortSignal) {
      const { recentBatches } = await import('./batch-analysis-api')
      return (
        await parse(
          await request(`${jobsPath}/batches`, { signal }),
          recentBatches,
        )
      ).batches
    },
    async analysisBatch(id: string, signal?: AbortSignal) {
      const { analysisBatch } = await import('./batch-analysis-api')
      return parse(
        await request(`${jobsPath}/batches/${encodeURIComponent(id)}`, {
          signal,
        }),
        analysisBatch,
      )
    },
    async startAnalysis(selection: AnalysisSelection) {
      const response = await request(jobsPath, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(selection),
      })
      expectStatus(response, 202)
      return parse(response, analysisJob)
    },
    async analysisProviders(signal?: AbortSignal) {
      return parse(
        await request(`${jobsPath}/providers`, { signal }),
        providerOptions,
      )
    },
    async analysisJob(id: string, signal?: AbortSignal) {
      return parse(await request(jobPath(id), { signal }), analysisJob)
    },
    async changeAnalysis(id: string, action: 'cancel' | 'retry') {
      const response = await request(`${jobPath(id)}/${action}`, {
        method: 'POST',
      })
      expectStatus(response, action === 'cancel' ? 200 : 202)
      return parse(response, analysisJob)
    },
    async reportOverview(id: string, signal?: AbortSignal) {
      return parse(
        await request(`${jobPath(id)}/report/overview`, { signal }),
        reportOverview,
      )
    },
    async citationLinks(
      id: string,
      citationOffset: number,
      referenceOffset: number,
      signal?: AbortSignal,
    ) {
      const { citationLinks } = await import('./citation-report-api')
      const query = new URLSearchParams({
        citationOffset: String(citationOffset),
        referenceOffset: String(referenceOffset),
      })
      return parse(
        await request(`${jobPath(id)}/report/citation-links?${query}`, {
          signal,
        }),
        citationLinks,
      )
    },
    async referenceVerification(
      id: string,
      index: number,
      doi?: string,
      signal?: AbortSignal,
    ) {
      const { referenceVerification } = await import('./citation-report-api')
      return parse(
        await request(
          `${jobPath(id)}/report/references/${index}/verification`,
          doi
            ? {
                method: 'POST',
                headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify({
                  provider: 'crossref',
                  consent: true,
                  doi,
                }),
                signal,
              }
            : { signal },
          12_000,
        ),
        referenceVerification,
      )
    },
    async writingReport(id: string, signal?: AbortSignal) {
      const { writingReport } = await import('./writing-report-api')
      return parse(
        await request(`${jobPath(id)}/report/writing`, { signal }),
        writingReport,
      )
    },
    async aiAssessmentReport(id: string, signal?: AbortSignal) {
      const { aiAssessmentReport } = await import('./ai-assessment-api')
      return parse(
        await request(
          `${jobPath(id)}/report/ai-assessment`,
          { signal },
          18_000,
        ),
        aiAssessmentReport,
      )
    },
    async semanticCandidates(id: string) {
      const result = await parse(
        await request(
          `${jobPath(id)}/report/semantic-candidates`,
          { method: 'POST' },
          20_000,
        ),
        semanticCandidates,
      )
      if (result.jobId !== id) throw new ApiError('INVALID_RESPONSE')
      return result
    },
    async reportView(
      id: string,
      filters?: AnalysisFilters,
      signal?: AbortSignal,
    ) {
      const { reportView } = await import('./report-view-api')
      return parse(
        await request(
          `${jobPath(id)}/report/view`,
          filters
            ? {
                method: 'POST',
                headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify(filters),
                signal,
              }
            : { signal },
        ),
        reportView,
      )
    },
    async exportReport(
      jobId: string,
      filters: AnalysisFilters,
      format: ReportFormat,
    ) {
      const mediaType = reportContentTypes[format]
      const response = await request(
        `${jobPath(jobId)}/report/export/${format}`,
        {
          method: 'POST',
          headers: {
            Accept: mediaType,
            'Content-Type': 'application/json',
          },
          body: JSON.stringify({ filters }),
        },
      )
      const limit = 4 * 1024 * 1024
      if (
        response.headers.get('content-type')?.split(';')[0] !== mediaType ||
        Number(response.headers.get('content-length')) > limit
      )
        throw new ApiError('INVALID_RESPONSE')
      const file = await response.blob()
      if (!file.size || file.size > limit)
        throw new ApiError('INVALID_RESPONSE')
      return file
    },
    async reportShares(jobId: string, signal?: AbortSignal) {
      const { shareList } = await import('./share-api')
      return parse(
        await request(`${jobPath(jobId)}/report/shares`, { signal }),
        shareList,
      )
    },
    async createReportShare(
      jobId: string,
      filters: AnalysisFilters,
      hours: number,
    ) {
      const { newShare } = await import('./share-api')
      return parse(
        await request(
          `${jobPath(jobId)}/report/shares`,
          jsonRequest('POST', { filters, hours, acknowledge: true }),
        ),
        newShare,
      )
    },
    async revokeReportShare(jobId: string, shareId: string) {
      expectStatus(
        await request(
          `${jobPath(jobId)}/report/shares/${encodeURIComponent(shareId)}`,
          { method: 'DELETE' },
        ),
        204,
      )
    },
    async openReportShare(token: string, signal?: AbortSignal) {
      const { sharedReport } = await import('./share-api')
      return parse(
        await request(
          '/v1/report-shares/open',
          jsonRequest('POST', { token }, signal),
        ),
        sharedReport,
      )
    },
    async reportComparison(
      id: string,
      sourceId: string,
      matchIndex: number,
      signal?: AbortSignal,
    ) {
      return parse(
        await request(
          `${jobPath(id)}/report/sources/${encodeURIComponent(sourceId)}/matches/${matchIndex}`,
          { signal },
        ),
        reportComparison,
      )
    },
    sourceRecord(sourceId: string) {
      return `${apiBase}/v1/sources/${encodeURIComponent(sourceId)}`
    },
    async documents(
      query: string,
      cursor?: string,
      signal?: AbortSignal,
      filters?: LibraryFilters,
    ) {
      const parameters = new URLSearchParams({ q: query })
      if (cursor) parameters.set('cursor', cursor)
      if (filters?.folder) parameters.set('folder', filters.folder)
      if (filters?.tag) parameters.set('tag', filters.tag)
      if (filters?.sort && filters.sort !== 'newest')
        parameters.set('sort', filters.sort)
      return parse(
        await request(`${documentsPath}?${parameters}`, { signal }),
        libraryResponse,
      )
    },
    async libraryLabels(signal?: AbortSignal) {
      const response = await request(`${documentsPath}/organization`, {
        signal,
      })
      return (
        await parse(
          response,
          z.object({ labels: z.array(libraryLabel).max(200) }),
        )
      ).labels
    },
    async saveLibraryLabel(
      input: { kind: LibraryLabel['kind']; name: string },
      id?: string,
    ) {
      const response = await request(
        `${documentsPath}/organization${id ? '/' + encodeURIComponent(id) : ''}`,
        {
          method: id ? 'PATCH' : 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify(id ? { name: input.name } : input),
        },
      )
      return (await parse(response, z.object({ label: libraryLabel }))).label
    },
    async deleteLibraryLabel(id: string) {
      expectStatus(
        await request(
          `${documentsPath}/organization/${encodeURIComponent(id)}`,
          { method: 'DELETE' },
        ),
        204,
      )
    },
    async setDocumentLabels(
      id: string,
      folderId: string | null,
      tagIds: string[],
    ) {
      expectStatus(
        await request(`${documentPath(id)}/organization`, {
          method: 'PUT',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ folderId, tagIds }),
        }),
        204,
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
    async documentVersion(id: string, versionId: string, signal?: AbortSignal) {
      return (
        await parse(
          await request(documentPath(id, versionId), { signal }),
          versionResponse,
        )
      ).version
    },
    async documentVersions(id: string, before?: number, signal?: AbortSignal) {
      const path = `${documentPath(id)}/versions${before ? `?before=${before}` : ''}`
      return parse(await request(path, { signal }), versionPage)
    },
    async compareDocumentVersions(
      id: string,
      before: string,
      after: string,
      signal?: AbortSignal,
    ) {
      const { versionComparison } = await import('./version-api')
      const query = new URLSearchParams({ before, after })
      const comparison = await parse(
        await request(`${documentPath(id)}/versions/compare?${query}`, {
          signal,
        }),
        versionComparison,
      )
      if (
        comparison.before.versionId !== before ||
        comparison.after.versionId !== after
      )
        throw new ApiError('INVALID_RESPONSE')
      return comparison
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
      return upload(
        `${apiBase}${documentsPath}`,
        input,
        progress,
        signal,
        documentResponse,
      ).then(({ document }) => document)
    },
    uploadVersion(
      id: string,
      file: File,
      progress: (percentage: number | null) => void,
      signal: AbortSignal,
    ) {
      return upload(
        `${apiBase}${documentPath(id)}/versions`,
        { file },
        progress,
        signal,
        versionResponse,
      ).then(({ version }) => version)
    },
    async uploadBatch(files: readonly File[], signal?: AbortSignal) {
      const { batchUploadResult } = await import('./batch-upload-api')
      const body = new FormData()
      files.forEach((file) => body.append('file', file))
      const result = await parse(
        await request(
          `${documentsPath}/batch`,
          { method: 'POST', body, signal },
          120_000,
        ),
        batchUploadResult,
      )
      if (
        result.items.length !== files.length ||
        result.items.some((item, index) => item.index !== index)
      )
        throw new ApiError('INVALID_RESPONSE')
      return result.items
    },
  }
}

function upload<Schema extends z.ZodType>(
  path: string,
  input: UploadInput,
  progress: (percentage: number | null) => void,
  signal: AbortSignal,
  schema: Schema,
) {
  return new Promise<z.output<Schema>>((resolve, reject) => {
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
      const result = schema.safeParse(xhr.response)
      if (result.success) resolve(result.data)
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
