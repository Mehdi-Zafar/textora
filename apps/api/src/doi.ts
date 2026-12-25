import { Buffer } from 'node:buffer'

const doiUrl = /^https?:\/\/(?:dx\.)?doi\.org\/([^?#]+)(?:[?#].*)?$/iu

export function normalizeDoi(input: string): string | undefined {
  if (input.length > 2048) return undefined
  const trimmed = input.trim()
  const path = doiUrl.exec(trimmed)?.[1]
  let doi = trimmed.replace(/^doi:\s*/iu, '')
  if (path) {
    try {
      doi = decodeURIComponent(path)
    } catch {
      return undefined
    }
  }
  if (
    Buffer.byteLength(doi) > 512 ||
    !/^10\.\d+(?:\.\d+)*\/[^\s\p{C}]+$/u.test(doi)
  )
    return undefined

  // DOI equivalence folds ASCII letters only.
  return doi.replace(/[A-Z]/gu, (letter) => letter.toLowerCase())
}

export function doiPath(doi: string) {
  const slash = doi.indexOf('/')
  const suffix = doi.slice(slash + 1)
  return suffix === '.' || suffix === '..'
    ? encodeURIComponent(doi)
    : `${doi.slice(0, slash)}/${encodeURIComponent(suffix)}`
}
