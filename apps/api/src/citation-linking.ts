import type { z } from 'zod'
import type { citationData } from './citation-data.js'

type Snapshot = z.infer<typeof citationData>
type Target = Snapshot['citations'][number]['targets'][number]
type AuthorYear = Extract<Target, { kind: 'author-year' }>
type Numbered = Extract<Target, { kind: 'numbered' }>
type Reference = Snapshot['references'][number]
type Candidate = { referenceIndex: number; range: Reference['range'] }
type LinkCounts = {
  linked: number
  missing: number
  ambiguous: number
  unresolved: number
}
type CitationStatus = keyof LinkCounts | 'partial'
type ReferenceStatus =
  'linked' | 'ambiguous' | 'unused' | 'unresolved' | 'unparsed'

const detailLimit = 16
export const citationLinkProfile = 'citation-links-v1'

function addCandidate<K>(
  groups: Map<K, Candidate[]>,
  key: K,
  candidate: Candidate,
) {
  const group = groups.get(key)
  if (group) group.push(candidate)
  else groups.set(key, [candidate])
}

function authorKey({ authors, year }: AuthorYear, abbreviated = false) {
  const names = (abbreviated ? authors.slice(0, 1) : authors).map((name) =>
    name
      .normalize('NFC')
      .toLowerCase()
      .replace(/[‘’]/gu, "'")
      .trim()
      .replace(/\s+/gu, ' '),
  )
  return JSON.stringify([year, names])
}

function lowerBound(numbers: number[], value: number) {
  let start = 0
  let end = numbers.length
  while (start < end) {
    const middle = Math.floor((start + end) / 2)
    if (numbers[middle]! < value) start = middle + 1
    else end = middle
  }
  return start
}

function numberedDetails(
  target: Numbered,
  found: number[],
  candidatesByNumber: Map<number, Candidate[]>,
) {
  const candidates: Candidate[] = []
  const unmatchedNumbers: { first: number; last: number }[] = []
  let next = target.first
  let detailsTruncated = false
  for (const number of found) {
    if (next < number) {
      if (unmatchedNumbers.length < detailLimit)
        unmatchedNumbers.push({ first: next, last: number - 1 })
      else detailsTruncated = true
    }
    next = number + 1
    const group = candidatesByNumber.get(number)!
    if (candidates.length + group.length > detailLimit) detailsTruncated = true
    candidates.push(...group.slice(0, detailLimit - candidates.length))
  }
  if (next <= target.last) {
    if (unmatchedNumbers.length < detailLimit)
      unmatchedNumbers.push({ first: next, last: target.last })
    else detailsTruncated = true
  }
  return { candidates, unmatchedNumbers, detailsTruncated }
}

function citationStatus(counts: LinkCounts): CitationStatus {
  const populated = (Object.keys(counts) as (keyof LinkCounts)[]).filter(
    (key) => counts[key] > 0,
  )
  return populated.length === 1 ? populated[0]! : 'partial'
}

export function linkCitationPage(
  data: Snapshot,
  citationOffset: number,
  referenceOffset: number,
  pageSize: number,
) {
  const numbered = new Map<number, Candidate[]>()
  const authored = new Map<string, Candidate[]>()
  const abbreviated = new Map<string, Candidate[]>()
  const references: { status: ReferenceStatus; duplicateKey: boolean }[] = []
  for (const [referenceIndex, reference] of data.references.entries()) {
    const { key, range } = reference
    const candidate = { referenceIndex, range }
    const usable = key && (key.kind === 'numbered' || !key.etAl)
    references.push({
      status: usable ? 'unused' : 'unparsed',
      duplicateKey: false,
    })
    if (key?.kind === 'numbered') addCandidate(numbered, key.first, candidate)
    else if (key && usable) {
      addCandidate(authored, authorKey(key), candidate)
      if (key.authors.length >= 3)
        addCandidate(abbreviated, authorKey(key, true), candidate)
    }
  }

  for (const groups of [numbered.values(), authored.values()]) {
    for (const group of groups) {
      if (group.length < 2) continue
      for (const { referenceIndex } of group)
        references[referenceIndex]!.duplicateKey = true
    }
  }

  const completeBibliography = Boolean(
    data.bibliographySection &&
    !data.truncated &&
    references.every(({ status }) => status !== 'unparsed'),
  )
  const numbers = [...numbered.keys()].sort((left, right) => left - right)
  const duplicateCounts = [0]
  for (const number of numbers)
    duplicateCounts.push(
      duplicateCounts.at(-1)! + Number(numbered.get(number)!.length > 1),
    )
  const numberUsage = new Int32Array(numbers.length + 1)
  const authorUsage = new Set<Candidate[]>()
  const citationCounts = {
    linked: 0,
    missing: 0,
    ambiguous: 0,
    unresolved: 0,
    partial: 0,
  }
  const citations = []

  for (const [citationIndex, citation] of data.citations.entries()) {
    const show =
      citationIndex >= citationOffset &&
      citationIndex < citationOffset + pageSize
    const targets = []
    const totals: LinkCounts = {
      linked: 0,
      ambiguous: 0,
      missing: 0,
      unresolved: 0,
    }
    for (const target of citation.targets) {
      const counts: LinkCounts = {
        linked: 0,
        ambiguous: 0,
        missing: 0,
        unresolved: 0,
      }
      if (target.kind === 'numbered') {
        const start = lowerBound(numbers, target.first)
        const end = lowerBound(numbers, target.last + 1)
        counts.ambiguous = duplicateCounts[end]! - duplicateCounts[start]!
        counts.linked = end - start - counts.ambiguous
        const absent = target.last - target.first + 1 - (end - start)
        numberUsage[start] = numberUsage[start]! + 1
        numberUsage[end] = numberUsage[end]! - 1
        counts[completeBibliography ? 'missing' : 'unresolved'] = absent
        if (show)
          targets.push({
            target,
            counts,
            ...numberedDetails(target, numbers.slice(start, end), numbered),
          })
      } else {
        const matches = (target.etAl ? abbreviated : authored).get(
          authorKey(target, target.etAl),
        )
        const count = matches?.length ?? 0
        if (matches) authorUsage.add(matches)
        counts.linked = Number(count === 1)
        counts.ambiguous = Number(count > 1)
        counts[completeBibliography ? 'missing' : 'unresolved'] = Number(
          count === 0,
        )
        if (show)
          targets.push({
            target,
            counts,
            candidates: matches?.slice(0, detailLimit) ?? [],
            unmatchedNumbers: [],
            detailsTruncated: count > detailLimit,
          })
      }
      totals.linked += counts.linked
      totals.ambiguous += counts.ambiguous
      totals.missing += counts.missing
      totals.unresolved += counts.unresolved
    }
    const status = citationStatus(totals)
    citationCounts[status]++
    if (show)
      citations.push({
        citationIndex,
        range: citation.range,
        form: citation.form,
        status,
        targets,
      })
  }

  function recordUsage(group: Candidate[]) {
    for (const { referenceIndex } of group) {
      const row = references[referenceIndex]!
      if (group.length === 1) row.status = 'linked'
      else if (row.status !== 'linked') row.status = 'ambiguous'
    }
  }

  let active = 0
  for (const [index, number] of numbers.entries()) {
    active += numberUsage[index]!
    if (active > 0) recordUsage(numbered.get(number)!)
  }
  for (const group of authorUsage) recordUsage(group)

  const referenceCounts = {
    linked: 0,
    ambiguous: 0,
    unused: 0,
    unresolved: 0,
    unparsed: 0,
    duplicateEntries: 0,
  }
  for (const row of references) {
    if (data.truncated && row.status === 'unused') row.status = 'unresolved'
    referenceCounts[row.status]++
    if (row.duplicateKey) referenceCounts.duplicateEntries++
  }
  const referenceRows = data.references
    .slice(referenceOffset, referenceOffset + pageSize)
    .map((reference, index) => {
      const referenceIndex = referenceOffset + index
      return { referenceIndex, ...reference, ...references[referenceIndex]! }
    })

  return {
    citationCounts,
    referenceCounts,
    citations,
    references: referenceRows,
  }
}
