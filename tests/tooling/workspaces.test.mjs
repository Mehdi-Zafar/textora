import assert from 'node:assert/strict'
import { accessSync, readFileSync, realpathSync } from 'node:fs'
import test from 'node:test'
import { URL } from 'node:url'

const root = new URL('../../', import.meta.url)

const workspaces = [
  'apps/api',
  'apps/web',
  'apps/worker',
  'packages/config',
  'packages/types',
  'packages/ui',
  'packages/validation',
]

const readJson = (path) => JSON.parse(readFileSync(new URL(path, root), 'utf8'))

test('npm resolves each private workspace to its repository directory', () => {
  const lock = readJson('package-lock.json')

  for (const path of workspaces) {
    const manifest = readJson(`${path}/package.json`)
    const name = `@textora/${path.split('/').at(-1)}`
    const entry = lock.packages[`node_modules/${name}`]

    assert.equal(manifest.name, name)
    assert.equal(manifest.private, true, name)
    assert.equal(lock.packages[path]?.version, manifest.version, name)
    assert.equal(entry?.link, true, name)
    assert.equal(entry?.resolved, path, name)
    assert.equal(
      realpathSync(new URL(`node_modules/${name}`, root)),
      realpathSync(new URL(path, root)),
      name,
    )
  }
})

test('the configuration workspace exposes shared tooling presets', () => {
  for (const preset of [
    'eslint',
    'prettier',
    'tsconfig/node.json',
    'tsconfig/browser.json',
  ]) {
    accessSync(new URL(import.meta.resolve(`@textora/config/${preset}`)))
  }
})
