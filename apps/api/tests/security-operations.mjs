import { randomUUID } from 'node:crypto'
import { readFileSync } from 'node:fs'
import { URL } from 'node:url'

const { paths } = JSON.parse(
  readFileSync(new URL('../openapi.json', import.meta.url), 'utf8'),
)
const id = randomUUID()
const values = { matchIndex: '0', referenceIndex: '0', format: 'json' }
const consent = { provider: 'crossref', doi: '10.1234/example', consent: true }

// Valid bodies, so a refusal comes from authorization and not from validation.
const bodies = {
  'patch /v1/documents/{documentId}': { title: 'Changed title' },
  'put /v1/documents/{documentId}/organization': { folderId: null, tagIds: [] },
  'patch /v1/documents/organization/{labelId}': { name: 'Changed label' },
  'post /v1/documents/{documentId}/versions/{versionId}/exact-matches': {
    sourceId: id,
  },
  'post /v1/documents/{documentId}/versions/{versionId}/near-exact-matches': {
    sourceId: id,
  },
  'post /v1/analysis-jobs/{jobId}/report/shares': {
    hours: 1,
    acknowledge: true,
  },
  'post /v1/analysis-jobs/{jobId}/report/references/{referenceIndex}/verification':
    consent,
}

/** Every documented operation except health checks, with a request that passes validation. */
export const operations = Object.entries(paths)
  .filter(([path]) => path.startsWith('/v1/'))
  .flatMap(([path, methods]) =>
    Object.entries(methods)
      .filter(([method]) => method !== 'parameters')
      .map(([method, { security }]) => ({
        method,
        path,
        url: fill(path),
        secured: Boolean(security?.length),
        body:
          method === 'get' ? undefined : (bodies[`${method} ${path}`] ?? {}),
      })),
  )

export function fill(path, ids = {}) {
  return path.replace(/\{(\w+)\}/gu, (_match, name) =>
    String(ids[name] ?? values[name] ?? id),
  )
}
