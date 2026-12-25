import { isIP } from 'node:net'
import { isAbsolute, relative, resolve, sep } from 'node:path'
import { fileURLToPath, URL } from 'node:url'
import { z } from 'zod'
import { defaultLimits } from './quotas.js'

const webOrigin = z.url().pipe(
  z.string().refine((value) => {
    const url = new URL(value)
    return (
      value === url.origin &&
      (url.protocol === 'https:' ||
        (url.protocol === 'http:' &&
          ['127.0.0.1', 'localhost', '[::1]'].includes(url.hostname)))
    )
  }),
)

const postgresUrl = z.url().pipe(
  z.string().refine((value) => {
    const url = new URL(value)
    return (
      ['postgres:', 'postgresql:'].includes(url.protocol) &&
      url.hostname !== '' &&
      url.pathname.length > 1
    )
  }),
)

const repositoryRoot = fileURLToPath(new URL('../../../', import.meta.url))
const dataRoot = resolve(repositoryRoot, 'data')

function within(root: string, path: string) {
  const difference = relative(root, path)
  return (
    difference !== '..' &&
    !difference.startsWith(`..${sep}`) &&
    !isAbsolute(difference)
  )
}

const storagePath = z
  .string()
  .trim()
  .min(1)
  .refine((value) => !value.includes('\0'))
  .transform((value) => resolve(repositoryRoot, value))
  .refine(
    (path) =>
      !within(path, repositoryRoot) &&
      (!within(repositoryRoot, path) || within(dataRoot, path)),
  )

const optIn = z
  .enum(['true', 'false'])
  .default('false')
  .transform((value) => value === 'true')

function budget(maximum: number) {
  return z
    .string()
    .regex(/^[1-9]\d*$/)
    .default(String(maximum))
    .transform(Number)
    .pipe(z.number().int().min(1).max(maximum))
}

function wholeNumber(maximum: number) {
  return z
    .string()
    .regex(/^[1-9]\d{0,8}$/)
    .transform(Number)
    .pipe(z.number().int().min(1).max(maximum))
}

const mebibyte = 1024 * 1024

const schema = z.object({
  API_HOST: z
    .string()
    .refine((host) => isIP(host) !== 0)
    .default('127.0.0.1'),
  API_PORT: z
    .string()
    .regex(/^[0-9]{1,5}$/)
    .default('3000')
    .transform(Number)
    .pipe(z.number().int().min(1).max(65535)),
  TEXTORA_LOG_LEVEL: z.enum(['debug', 'info', 'warn', 'error']).default('info'),
  WEB_ORIGIN: webOrigin.default('http://127.0.0.1:5173'),
  DATABASE_URL: z.preprocess(
    (value) => (value === '' ? undefined : value),
    postgresUrl.optional(),
  ),
  TEXTORA_STORAGE_DIR: z.preprocess(
    (value) => (value === '' ? undefined : value),
    storagePath.optional(),
  ),
  TEXTORA_ACCOUNT_STORAGE_MIB: wholeNumber(1_048_576).default(
    defaultLimits.storageBytes / mebibyte,
  ),
  TEXTORA_ACCOUNT_DOCUMENTS: wholeNumber(100_000).default(
    defaultLimits.documents,
  ),
  TEXTORA_ACCOUNT_SOURCES: wholeNumber(100_000).default(defaultLimits.sources),
  TEXTORA_ACCOUNT_ACTIVE_JOBS: wholeNumber(100).default(
    defaultLimits.activeJobs,
  ),
  TEXTORA_ANALYSIS_RETENTION_DAYS: z.preprocess(
    (value) => (value === '' ? undefined : value),
    wholeNumber(3650).optional(),
  ),
  ANALYSIS_SERVICE_URL: z.preprocess(
    (value) => (value === '' ? undefined : value),
    webOrigin.optional(),
  ),
  TEXTORA_ANALYSIS_TOKEN: z.preprocess(
    (value) => (value === '' ? undefined : value),
    z
      .string()
      .regex(/^[A-Za-z0-9_-]{32,256}$/)
      .optional(),
  ),
  TEXTORA_SEMANTIC_INDEX_ENABLED: optIn,
  TEXTORA_CONNECTED_DISCOVERY: optIn,
  TEXTORA_CROSSREF_ENABLED: optIn,
  TEXTORA_OPENALEX_ENABLED: optIn,
  TEXTORA_OPENALEX_FREE_KEY: z.preprocess(
    (value) => (value === '' ? undefined : value),
    z
      .string()
      .regex(/^[A-Za-z0-9_-]{8,128}$/)
      .optional(),
  ),
  TEXTORA_EUROPE_PMC_ENABLED: optIn,
  TEXTORA_SEARXNG_URL: z.preprocess(
    (value) =>
      value === ''
        ? undefined
        : typeof value === 'string'
          ? value.replace(/\/$/u, '')
          : value,
    webOrigin.optional(),
  ),
  TEXTORA_CROSSREF_MAILTO: z.preprocess(
    (value) => (value === '' ? undefined : value),
    z.email().max(254).optional(),
  ),
  TEXTORA_DISCOVERY_REQUESTS_PER_PROVIDER: budget(3),
  TEXTORA_DISCOVERY_CANDIDATES_PER_REQUEST: budget(10),
  TEXTORA_DISCOVERY_TIMEOUT_MS: budget(45_000),
})

export class ConfigurationError extends Error {
  constructor(readonly fields: string[]) {
    super('Invalid service configuration.')
  }
}

export function loadConfig(environment: NodeJS.ProcessEnv) {
  const result = schema.safeParse(environment)
  if (!result.success) {
    throw new ConfigurationError(
      result.error.issues.map((issue) => issue.path.join('.')),
    )
  }

  const {
    API_HOST: host,
    API_PORT: port,
    TEXTORA_LOG_LEVEL: logLevel,
    WEB_ORIGIN: origin,
    DATABASE_URL: databaseUrl,
    TEXTORA_STORAGE_DIR: storageDir,
    ANALYSIS_SERVICE_URL: analysisUrl,
    TEXTORA_ANALYSIS_TOKEN: analysisToken,
    TEXTORA_CONNECTED_DISCOVERY: discoveryEnabled,
    TEXTORA_CROSSREF_ENABLED: crossrefEnabled,
    TEXTORA_CROSSREF_MAILTO: crossrefMailto,
    TEXTORA_DISCOVERY_REQUESTS_PER_PROVIDER: requestsPerProvider,
    TEXTORA_DISCOVERY_CANDIDATES_PER_REQUEST: candidatesPerRequest,
    TEXTORA_DISCOVERY_TIMEOUT_MS: timeoutMs,
  } = result.data
  return {
    host,
    port,
    logLevel,
    origin,
    databaseUrl,
    storageDir,
    limits: {
      storageBytes: result.data.TEXTORA_ACCOUNT_STORAGE_MIB * mebibyte,
      documents: result.data.TEXTORA_ACCOUNT_DOCUMENTS,
      sources: result.data.TEXTORA_ACCOUNT_SOURCES,
      activeJobs: result.data.TEXTORA_ACCOUNT_ACTIVE_JOBS,
    },
    retentionDays: result.data.TEXTORA_ANALYSIS_RETENTION_DAYS,
    analysisUrl,
    analysisToken,
    semanticIndexEnabled: result.data.TEXTORA_SEMANTIC_INDEX_ENABLED,
    discovery: {
      enabled: discoveryEnabled,
      crossref: { enabled: crossrefEnabled, mailto: crossrefMailto },
      openAlex: {
        enabled: result.data.TEXTORA_OPENALEX_ENABLED,
        key: result.data.TEXTORA_OPENALEX_FREE_KEY,
      },
      europePmc: result.data.TEXTORA_EUROPE_PMC_ENABLED,
      searxngUrl: result.data.TEXTORA_SEARXNG_URL,
      limits: { requestsPerProvider, candidatesPerRequest, timeoutMs },
    },
  }
}
