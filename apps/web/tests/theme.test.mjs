// @vitest-environment node
import { readFileSync } from 'node:fs'
import { URL } from 'node:url'
import { expect, test } from 'vitest'

test('light and dark palettes provide the semantic tokens used by components', () => {
  const stylesheet = readFileSync(
    new URL('../src/styles.css', import.meta.url),
    'utf8',
  )
  const [light, dark] = stylesheet.split(":root[data-theme='dark']")
  expect(light).toContain('color-scheme: light')
  expect(dark).toContain('color-scheme: dark')
  for (const token of [
    'background',
    'foreground',
    'surface',
    'primary',
    'success',
    'error',
  ]) {
    expect(light).toMatch(new RegExp(`--${token}: #[a-f0-9]+;`, 'i'))
    expect(dark).toMatch(new RegExp(`--${token}: #[a-f0-9]+;`, 'i'))
  }
})
