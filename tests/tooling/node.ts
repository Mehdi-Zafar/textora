import { readFile } from 'node:fs/promises'

export const readFixture = () =>
  readFile(new URL('./node.ts', import.meta.url), 'utf8')

// @ts-expect-error This target does not include the DOM.
export const browserOnly = () => document.title
