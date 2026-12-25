import assert from 'node:assert/strict'
import { test } from 'node:test'
import {
  calculateSimilarity,
  prepareSimilarity,
  scoreFilters,
} from '../dist/similarity-score.js'

const words = (count) =>
  Array.from({ length: count }, (_, i) => [i * 2, i * 2 + 1])
const exact = (submittedWordStart, wordCount) => ({
  submittedWordStart,
  wordCount,
})
const near = (start, count) => ({
  submittedWordStart: start,
  submittedWordCount: count,
  sourceWordCount: count,
  alignment: [
    { operation: 'equal', wordCount: 3 },
    { operation: 'substitution', wordCount: 1 },
    { operation: 'equal', wordCount: count - 4 },
  ],
})
const a = '6e6d64a2-3ff7-45c7-9f9e-aad043797582'
const b = '439f9be6-cc49-4895-9388-d898e7fae09d'

test('score matches the oracle across sources and exact wins overlap', () => {
  const text = { wordRanges: words(50), quotations: [], bibliography: [80, 99] }
  const evidence = [
    {
      sourceId: a,
      exact: { matches: [exact(0, 10), exact(0, 10)] },
      nearExact: null,
    },
    {
      sourceId: b,
      exact: { matches: [exact(12, 8)] },
      nearExact: { matches: [near(5, 10)] },
    },
  ]
  const before = JSON.parse(JSON.stringify(evidence))
  const score = (filters) =>
    calculateSimilarity(text, evidence, scoreFilters.parse(filters))
  const { exactWords, nearExactWords, eligibleWords, percentage } = score({})
  assert.deepEqual(
    { exactWords, nearExactWords, eligibleWords, percentage },
    {
      exactWords: 18,
      nearExactWords: 2,
      eligibleWords: 50,
      percentage: 40,
    },
  )
  assert.equal(score({ excludeBibliography: true }).percentage, 50)
  assert.equal(score({ excludedSourceIds: [a] }).percentage, 30)
  assert.equal(score({ excludedSourceIds: [a.toUpperCase()] }).percentage, 30)
  assert.equal(score({ matchTypes: ['near-exact'] }).percentage, 20)
  assert.equal(score({ minimumMatchWords: 11 }).percentage, 0)
  assert.equal(score({ excludedSourceIds: [a, b] }).status, 'no-coverage')
  assert.deepEqual(evidence, before)
})

test('exclusions intersect original UTF-16 ranges and near-exact gaps receive no credit', () => {
  const text = {
    wordRanges: [[2, 4], ...words(7).map(([s, e]) => [s + 5, e + 5])],
    quotations: [[3, 6]],
    bibliography: null,
  }
  const match = {
    submittedWordStart: 0,
    submittedWordCount: 8,
    sourceWordCount: 8,
    alignment: [
      { operation: 'equal', wordCount: 3 },
      { operation: 'insertion', wordCount: 1 },
      { operation: 'equal', wordCount: 3 },
      { operation: 'deletion', wordCount: 1 },
      { operation: 'equal', wordCount: 1 },
    ],
  }
  const source = { sourceId: a, exact: null, nearExact: { matches: [match] } }
  const score = calculateSimilarity(
    text,
    [source],
    scoreFilters.parse({ excludeQuotations: true }),
  )
  assert.equal(score.eligibleWords, 6)
  assert.equal(score.nearExactWords, 5)
})

test('empty denominator, unavailable coverage and a real zero are distinct', () => {
  const text = {
    wordRanges: words(8),
    quotations: [[0, 15]],
    bibliography: null,
  }
  const filters = scoreFilters.parse({})
  assert.equal(calculateSimilarity(text, [], filters).percentage, null)
  const source = { sourceId: a, exact: { matches: [] }, nearExact: null }
  assert.equal(calculateSimilarity(text, [source], filters).percentage, 0)
  const noWords = { ...source, exact: { matches: [], sourceWordCount: 0 } }
  assert.equal(
    calculateSimilarity(text, [noWords], filters).status,
    'no-coverage',
  )
  const empty = calculateSimilarity(text, [source], {
    ...filters,
    excludeQuotations: true,
  })
  assert.equal(empty.percentage, null)
  assert.equal(empty.status, 'no-eligible-words')
  assert.equal(
    calculateSimilarity(text, [source], {
      ...filters,
      matchTypes: ['near-exact'],
    }).status,
    'no-coverage',
  )
})

test('the filtered view preserves occurrence indices and masks excluded words and near-exact insertions', () => {
  const text = {
    wordRanges: words(12),
    quotations: [[1, 4]],
    bibliography: [18, 23],
  }
  const source = {
    sourceId: a,
    exact: { matches: [exact(0, 7)] },
    nearExact: {
      matches: [
        {
          submittedWordStart: 0,
          submittedWordCount: 10,
          sourceWordCount: 9,
          alignment: [
            { operation: 'equal', wordCount: 4 },
            { operation: 'insertion', wordCount: 1 },
            { operation: 'equal', wordCount: 5 },
          ],
        },
      ],
    },
  }
  const view = prepareSimilarity(
    text,
    scoreFilters.parse({
      matchTypes: ['near-exact'],
      excludeQuotations: true,
      excludeBibliography: true,
    }),
  )
  assert.deepEqual(view.excludedRanges(), [
    [2, 3],
    [18, 23],
  ])
  assert.equal(view.score([source]).eligibleWords, 8)
  assert.equal(view.score([source]).matchedWords, 7)
  assert.deepEqual(
    [...view.matches(source)],
    [
      {
        type: 'near-exact',
        matchIndex: 1,
        runs: [
          [0, 4],
          [5, 10],
        ],
        first: 0,
      },
    ],
  )
  const fullyExcluded = prepareSimilarity(
    { ...text, quotations: [[0, 15]] },
    scoreFilters.parse({ excludeQuotations: true, matchTypes: ['exact'] }),
  )
  assert.deepEqual([...fullyExcluded.matches(source)], [])
  assert.equal(fullyExcluded.score([source]).percentage, 0)
})
