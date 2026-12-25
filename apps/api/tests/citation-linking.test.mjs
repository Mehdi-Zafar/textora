import assert from 'node:assert/strict'
import test from 'node:test'
import { linkCitationPage } from '../dist/citation-linking.js'

const number = (first, last = first) => ({ kind: 'numbered', first, last })
const author = (authors, year, etAl = false) => ({
  kind: 'author-year',
  authors,
  year,
  etAl,
})

function snapshot(citations, references, overrides = {}) {
  return {
    profile: 'ieee-apa-citations-v1',
    bibliographySection: [1000, 50_000],
    truncated: false,
    citations: citations.map((targets, index) => ({
      range: [index * 10, index * 10 + 4],
      form: targets[0].kind === 'numbered' ? 'numbered' : 'parenthetical',
      targets,
    })),
    references: references.map((key, index) => ({
      range: [1100 + index * 20, 1110 + index * 20],
      key,
    })),
    ...overrides,
  }
}

test('IEEE interval links preserve gaps, duplicates and unused entries', () => {
  const data = snapshot(
    [[number(1, 4)], [number(4)], [number(7)], [number(8)]],
    [number(1), number(4), number(4), number(8), number(9)],
  )
  const report = linkCitationPage(data, 0, 0, 25)
  assert.deepEqual(
    report.citations.map(({ status }) => status),
    ['partial', 'ambiguous', 'missing', 'linked'],
  )
  const [interval] = report.citations[0].targets
  assert.deepEqual(interval.counts, {
    linked: 1,
    ambiguous: 1,
    missing: 2,
    unresolved: 0,
  })
  assert.deepEqual(interval.unmatchedNumbers, [{ first: 2, last: 3 }])
  assert.deepEqual(
    interval.candidates.map(({ referenceIndex }) => referenceIndex),
    [0, 1, 2],
  )
  assert.deepEqual(
    report.references.map(({ status, duplicateKey }) => [status, duplicateKey]),
    [
      ['linked', false],
      ['ambiguous', true],
      ['ambiguous', true],
      ['linked', false],
      ['unused', false],
    ],
  )
  assert.deepEqual(report.citationCounts, {
    linked: 1,
    missing: 1,
    ambiguous: 1,
    unresolved: 0,
    partial: 1,
  })
})

test('APA author order, suffixes, Unicode spelling and et al. keep their distinctions', () => {
  const data = snapshot(
    [
      [author(['Garci\u0301a', 'O’Neil'], '2020a')],
      [author(['O’Neil', 'García'], '2020a')],
      [author(['Garci\u0301a'], '2020b', true)],
      [author(['García', 'Vale', 'Li'], '2020b')],
      [author(['García'], '2020a', true)],
      [author(['Chen'], 'n.d.')],
    ],
    [
      author(['GARCÍA', "O'Neil"], '2020a'),
      author(['García', 'Vale', 'Li'], '2020b'),
      author(['García', 'Roe', 'Chen'], '2020b'),
      author(['Chen'], 'n.d.'),
      author(['Chen'], 'n.d.'),
      author(['Chen'], '2020'),
    ],
  )
  const report = linkCitationPage(data, 0, 0, 25)
  assert.deepEqual(
    report.citations.map(({ status }) => status),
    ['linked', 'missing', 'ambiguous', 'linked', 'missing', 'ambiguous'],
  )
  assert.deepEqual(
    report.references.map(({ status, duplicateKey }) => [status, duplicateKey]),
    [
      ['linked', false],
      ['linked', false],
      ['ambiguous', false],
      ['ambiguous', true],
      ['ambiguous', true],
      ['unused', false],
    ],
  )
  assert.equal(report.referenceCounts.duplicateEntries, 2)
  assert.deepEqual(
    report.citations[0].targets[0].candidates[0].range,
    [1100, 1110],
  )
})

test('missing bibliography or incomplete extraction reports unresolved findings', () => {
  const noSection = snapshot([[number(1)]], [], { bibliographySection: null })
  assert.equal(
    linkCitationPage(noSection, 0, 0, 25).citations[0].status,
    'unresolved',
  )
  const malformed = snapshot([[number(3)]], [null, number(1)])
  const partial = linkCitationPage(malformed, 0, 0, 25)
  assert.equal(partial.citations[0].status, 'unresolved')
  assert.equal(partial.references[0].status, 'unparsed')
  const truncated = snapshot(
    [[number(3)], [number(1)]],
    [number(1), number(2)],
    { truncated: true },
  )
  const result = linkCitationPage(truncated, 0, 0, 25)
  assert.deepEqual(
    result.citations.map(({ status }) => status),
    ['unresolved', 'linked'],
  )
  assert.equal(result.references[1].status, 'unresolved')
})

test('wide intervals and detail caps preserve accurate totals across pages', () => {
  const data = snapshot(
    [[number(1, 99_999)], [number(3)]],
    Array.from({ length: 20 }, (_, index) => number(index * 2 + 1)),
  )
  const first = linkCitationPage(data, 0, 0, 1)
  const last = linkCitationPage(data, 1, 19, 1)
  const [range] = first.citations[0].targets
  assert.equal(range.counts.linked, 20)
  assert.equal(range.counts.missing, 99_979)
  assert.equal(range.candidates.length, 16)
  assert.equal(range.unmatchedNumbers.length, 16)
  assert.equal(range.detailsTruncated, true)
  assert.equal(last.citations[0].citationIndex, 1)
  assert.equal(last.references[0].referenceIndex, 19)
  assert.equal(last.references[0].status, 'linked')
  assert.deepEqual(first.citationCounts, last.citationCounts)
  assert.deepEqual(first.referenceCounts, last.referenceCounts)
})
