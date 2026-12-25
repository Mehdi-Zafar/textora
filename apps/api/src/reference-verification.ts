import type { z } from 'zod'
import type { citationData } from './citation-data.js'
import type { DiscoveryResult } from './discovery.js'
import { normalizeDoi } from './doi.js'

type ReferenceKey = z.infer<typeof citationData>['references'][number]['key']
type LocalReason = 'entry-limit' | 'ambiguous-doi' | 'no-doi' | 'disabled'

const profile = 'crossref-reference-verification-v1'
const doiMention =
  /(?<![^\s([{<])(?:doi:\s*)?((?:https?:\/\/(?:dx\.)?doi\.org\/)?10\.\d+(?:\.\d+)*\/[^\s<>"“”]+)/giu
const apaDate = /\((?:\d{4}[a-z]?|n\.d\.)(?:,[^()\r\n]{1,36})?\)\s*\.\s*/u
const ieeeFields = /^\[\d+\]\s*([^"“]{1,800})["“]([^"”]{1,512})["”]/u
const ieeeAuthor =
  /^(?:\p{L}\.\s*){1,6}([\p{L}\p{M}'’-]+(?:\s+[\p{L}\p{M}'’-]+)*)$/u

function doiFromMention(mention: string) {
  let value = mention.replace(/[.,;]+$/u, '')
  for (const [open, close] of [
    ['(', ')'],
    ['[', ']'],
  ] as const) {
    let extra = value.split(close).length - value.split(open).length
    while (extra > 0 && value.endsWith(close)) {
      value = value.slice(0, -1)
      extra--
    }
  }
  return normalizeDoi(value)
}

function clearTitle(value: string | undefined) {
  const text = value?.replace(/\s+/gu, ' ').trim()
  return text && text.length <= 512 && /[\p{L}\p{N}]/u.test(text) ? text : null
}

export function referenceClaim(entry: string, key: ReferenceKey) {
  const authors = key?.kind === 'author-year' ? key.authors : []
  if (entry.length > 4_096)
    return { doi: null, reason: 'entry-limit' as const, title: null, authors }
  const identifiers = new Set(
    [...entry.matchAll(doiMention)].flatMap(([, mention]) => {
      const doi = doiFromMention(mention!)
      return doi ? [doi] : []
    }),
  )
  const doi = identifiers.size === 1 ? [...identifiers][0]! : null
  const reason: LocalReason = identifiers.size > 1 ? 'ambiguous-doi' : 'no-doi'
  if (key?.kind === 'numbered') {
    const fields = ieeeFields.exec(entry)
    const names = fields?.[1]
      ?.trim()
      .replace(/[\s,]+$/u, '')
      .split(/\s*,\s*(?:and\s+)?|\s+and\s+/u)
      .map((part) => ieeeAuthor.exec(part)?.[1])
    return {
      doi,
      reason,
      title: clearTitle(fields?.[2]),
      authors: names?.every((name) => name !== undefined) ? names : [],
    }
  }
  const date = key?.kind === 'author-year' ? apaDate.exec(entry) : null
  const body = date
    ? entry.slice(date.index + date[0].length).replace(/\s+/gu, ' ')
    : ''
  const title = /^(.{1,511}?[.!?])(?=\s|$)/u.exec(body)?.[1]
  return {
    doi,
    reason,
    title:
      title && !/^(?:doi:\s*|https?:\/\/|10\.\d+\/)/iu.test(title)
        ? clearTitle(title)
        : null,
    authors,
  }
}

function textKey(value: string) {
  return (
    value
      .normalize('NFC')
      .toLowerCase()
      .replace(/[’']/gu, '')
      .match(/[\p{L}\p{M}\p{N}]+|[+#&]/gu)
      ?.join(' ') ?? ''
  )
}

function field<T>(
  local: T,
  provider: T,
  localKey: string,
  providerKey: string,
) {
  return {
    local,
    provider,
    status:
      !localKey || !providerKey
        ? ('unresolved' as const)
        : localKey === providerKey
          ? ('match' as const)
          : ('mismatch' as const),
  }
}

export function localVerification(reason?: LocalReason) {
  return {
    profile,
    status: !reason
      ? 'not-checked'
      : reason === 'disabled' || reason === 'entry-limit'
        ? 'unavailable'
        : 'unresolved',
    reason: reason ?? null,
    title: null,
    authors: null,
    lookup: null,
    evidence: null,
  }
}

export function providerVerification(
  claim: ReturnType<typeof referenceClaim>,
  result: DiscoveryResult,
) {
  const candidate =
    result.status === 'complete' ? result.candidates[0] : undefined
  const lookup = {
    provider: result.provider,
    status: result.status,
    checkedAt: new Date().toISOString(),
    httpStatus: result.httpStatus ?? null,
    retryAfterMs: result.retryAfterMs ?? null,
  }
  if (
    !candidate ||
    result.candidates.length !== 1 ||
    candidate.doi !== claim.doi
  ) {
    const unresolved = result.status === 'unresolved'
    return {
      profile,
      status: unresolved ? 'unresolved' : 'unavailable',
      reason: unresolved
        ? 'doi-not-found'
        : result.status === 'complete'
          ? 'unavailable'
          : result.status,
      title: null,
      authors: null,
      lookup,
      evidence: null,
    }
  }
  const providerTitle = candidate.title ?? null
  const title = field(
    claim.title,
    providerTitle,
    textKey(claim.title ?? ''),
    textKey(providerTitle ?? ''),
  )
  const providerAuthors = candidate.authorNames ?? []
  const namesKey = (names: readonly string[]) => {
    const keys = names.map(textKey)
    return keys.every(Boolean) ? keys.join('\u0000') : ''
  }
  const authors = field<readonly string[]>(
    claim.authors,
    providerAuthors,
    namesKey(claim.authors),
    namesKey(providerAuthors),
  )
  const mismatch = title.status === 'mismatch' || authors.status === 'mismatch'
  const matched = title.status === 'match' && authors.status === 'match'
  return {
    profile,
    status: mismatch ? 'mismatch' : matched ? 'verified' : 'unresolved',
    reason: mismatch || matched ? null : 'incomplete-metadata',
    title,
    authors,
    lookup,
    evidence: {
      ...candidate.evidence,
      title: providerTitle,
      authors: [...candidate.authors],
      year: candidate.year ?? null,
    },
  }
}
