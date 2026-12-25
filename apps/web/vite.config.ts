import { isIP } from 'node:net'
import { resolve } from 'node:path'
import process from 'node:process'
import { fileURLToPath } from 'node:url'
import tailwindcss from '@tailwindcss/vite'
import react from '@vitejs/plugin-react'
import { loadEnv } from 'vite'
import { defineConfig } from 'vitest/config'
import { contentPolicy, pageHeaders } from './content-policy.js'
import { normalizeApiBase } from './src/api-base.js'

const envDir = fileURLToPath(new URL('../../', import.meta.url))
const appDir = fileURLToPath(new URL('./', import.meta.url))

function port(value: string | undefined, fallback: number, name: string) {
  if (value === undefined) return fallback
  const parsed = Number(value)
  if (!/^[0-9]{1,5}$/.test(value) || parsed < 1 || parsed > 65535) {
    throw new Error(`${name} must be a whole number from 1 through 65535.`)
  }
  return parsed
}

export default defineConfig(({ mode }) => {
  const env = loadEnv(mode, envDir, [
    'API_HOST',
    'API_PORT',
    'WEB_PORT',
    'VITE_API_BASE_URL',
  ])
  const apiBase = normalizeApiBase(env.VITE_API_BASE_URL)
  const apiPort = port(env.API_PORT, 3000, 'API_PORT')
  const apiHost = env.API_HOST ?? '127.0.0.1'
  const addressType = isIP(apiHost)
  if (!addressType) throw new Error('API_HOST must be an IPv4 or IPv6 address.')
  const proxyHost =
    apiHost === '0.0.0.0' ? '127.0.0.1' : apiHost === '::' ? '::1' : apiHost
  const proxyAddress = addressType === 6 ? `[${proxyHost}]` : proxyHost

  return {
    envDir,
    plugins: [react(), tailwindcss(), contentPolicy],
    server: {
      host: '127.0.0.1',
      port: port(env.WEB_PORT, 5173, 'WEB_PORT'),
      strictPort: true,
      fs: {
        allow: [
          appDir,
          resolve(envDir, 'node_modules'),
          resolve(envDir, 'packages/ui'),
        ],
      },
      proxy: {
        [`^${apiBase}(?:/|$)`]: {
          target: `http://${proxyAddress}:${apiPort}`,
          rewrite: (path) => path.slice(apiBase.length) || '/',
        },
      },
    },
    preview: { host: '127.0.0.1', strictPort: true, headers: pageHeaders },
    test: {
      environment: 'jsdom',
      setupFiles: ['./tests/setup.ts'],
      include: ['tests/**/*.test.{ts,tsx,mjs}'],
      allowOnly: !process.env.CI,
      reporters: process.env.CI ? ['default', 'junit'] : ['default'],
      outputFile: { junit: '../../test-results/vitest.xml' },
    },
  }
})
