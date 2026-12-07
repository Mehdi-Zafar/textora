import { isIP } from 'node:net'
import { isAbsolute, relative, resolve, sep } from 'node:path'
import { fileURLToPath, URL } from 'node:url'
import { z } from 'zod'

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
  } = result.data
  return {
    host,
    port,
    logLevel,
    origin,
    databaseUrl,
    storageDir,
    analysisUrl,
    analysisToken,
  }
}
