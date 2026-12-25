import process from 'node:process'
import { defineConfig, devices } from '@playwright/test'

const host = '127.0.0.1'
const apiPort = '4301'
const webPort = '4317'
const baseURL = `http://${host}:${webPort}`
const databaseUrl = process.env.TEXTORA_E2E_DATABASE_URL ?? ''
const redisUrl = process.env.TEXTORA_E2E_REDIS_URL ?? ''
const storage = process.env.TEXTORA_E2E_STORAGE ?? ''
const token = storage ? (process.env.TEXTORA_E2E_ANALYSIS_TOKEN ?? '') : ''
const analysisPort = '4320'
const analysisOrigin = `http://${host}:${analysisPort}`
const apiEnv = {
  API_HOST: host,
  API_PORT: apiPort,
  DATABASE_URL: databaseUrl,
  TEXTORA_STORAGE_DIR: storage,
  TEXTORA_ANALYSIS_TOKEN: token,
  ANALYSIS_SERVICE_URL: analysisOrigin,
  WEB_ORIGIN: baseURL,
  TEXTORA_LOG_LEVEL: 'error',
}
const ci = Boolean(process.env.CI)

export default defineConfig({
  testDir: './tests/e2e',
  testIgnore: [
    ...(databaseUrl ? [] : ['**/auth.spec.ts', '**/admin.spec.ts']),
    ...(token ? [] : ['**/documents.spec.ts', '**/accessibility.spec.ts']),
  ],
  outputDir: 'test-results/playwright',
  forbidOnly: ci,
  workers: ci ? 2 : undefined,
  reporter: ci
    ? [['line'], ['junit', { outputFile: 'test-results/playwright.xml' }]]
    : 'list',
  use: {
    baseURL,
    screenshot: 'only-on-failure',
    trace: 'retain-on-failure',
  },
  projects: [{ name: 'chromium', use: { ...devices['Desktop Chrome'] } }],
  webServer: [
    ...(token
      ? [
          {
            command: 'uv run --locked python -m textora_analysis',
            cwd: './services/analysis',
            url: `${analysisOrigin}/health/ready`,
            timeout: 60_000,
            env: {
              ANALYSIS_HOST: host,
              ANALYSIS_PORT: analysisPort,
              TEXTORA_ANALYSIS_TOKEN: token,
              TEXTORA_LOG_LEVEL: 'error',
            },
          },
        ]
      : []),
    {
      command: redisUrl
        ? 'npm run start --workspace @textora/api'
        : 'npm run build --workspace @textora/api && npm run start --workspace @textora/api',
      url: `http://${host}:${apiPort}/health/ready`,
      env: apiEnv,
      timeout: 60_000,
    },
    ...(redisUrl
      ? [
          {
            command: 'npm run start --workspace @textora/worker',
            env: { ...apiEnv, REDIS_URL: redisUrl },
            wait: { stdout: /analysis_worker_started/ },
            timeout: 60_000,
          },
        ]
      : []),
    {
      command: `npm run build --workspace @textora/web && npm run preview --workspace @textora/web -- --port ${webPort}`,
      url: baseURL,
      env: {
        API_HOST: host,
        API_PORT: apiPort,
        VITE_API_BASE_URL: '/api',
        WEB_PORT: webPort,
      },
      timeout: 60_000,
    },
  ],
})
