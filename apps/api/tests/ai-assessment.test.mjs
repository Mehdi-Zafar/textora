import assert from 'node:assert/strict'
import test from 'node:test'
import {
  aiAssessmentRelease,
  parseAssessment,
  projectAssessment,
} from '../dist/ai-assessment.js'

const profile =
  'tamarillo-tiny-int8@acfef1ee789731ef2d292f3b1e3bedb1f5f2ec07/english-passages-v1'
const text = '📚 ' + 'a'.repeat(600)
const result = {
  profile,
  status: 'available',
  coverage: {
    totalUtf16: text.length,
    reviewedUtf16: text.length,
    scoredUtf16: 600,
    truncated: false,
  },
  passages: [
    {
      range: [3, 203],
      tokenCount: 200,
      state: 'uncertain',
      reason: null,
      score: 0.9,
    },
    {
      range: [203, 403],
      tokenCount: 200,
      state: 'uncertain',
      reason: null,
      score: 0.5,
    },
    {
      range: [403, 603],
      tokenCount: 200,
      state: 'uncertain',
      reason: null,
      score: 0.1,
    },
  ],
}

test('public assessment only projects reviewed indicators and ships withheld', () => {
  assert.equal(aiAssessmentRelease, undefined)
  const display = projectAssessment(parseAssessment(result, text), 0.2, 0.8)
  assert.equal(display.status, 'available')
  assert.deepEqual(
    display.passages.map(({ state }) => state),
    ['elevated', 'uncertain', 'low'],
  )
  assert.ok(display.passages.every((row) => !('score' in row)))
})

test('assessment rejects split surrogate offsets, overlap, and inconsistent coverage', () => {
  for (const ranges of [
    [1, 203],
    [3, 204],
  ]) {
    const first = { ...result.passages[0], range: ranges }
    assert.throws(() =>
      parseAssessment(
        { ...result, passages: [first, ...result.passages.slice(1)] },
        text,
      ),
    )
  }
  assert.throws(() =>
    parseAssessment(
      { ...result, coverage: { ...result.coverage, scoredUtf16: 601 } },
      text,
    ),
  )
})
