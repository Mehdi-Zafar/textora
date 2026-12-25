import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import test from 'node:test'
import { URL } from 'node:url'
import { embeddingProfile } from '../dist/embedding-client.js'
import { passageWindows } from '../dist/semantic-index.js'
import {
  semanticReviewDefaults,
  semanticReviewReleased,
} from '../dist/semantic-review.js'

test('semantic windows retain UTF-16 boundaries and report a bounded prefix', () => {
  const original = `${'x'.repeat(899)}📚 wetland observations`
  assert.deepEqual(passageWindows(original, [[0, original.length]], 2), {
    windows: [
      { startUtf16: 0, text: 'x'.repeat(899) },
      { startUtf16: 899, text: '📚 wetland observations' },
    ],
    truncated: false,
  })
  assert.equal(
    passageWindows(original, [[0, original.length]], 1).truncated,
    true,
  )
})

test('the shipped report capability follows the frozen held-out result', () => {
  const measured = JSON.parse(
    readFileSync(
      new URL(
        '../../../tests/fixtures/similarity/semantic-heldout-results.json',
        import.meta.url,
      ),
    ),
  )
  assert.equal(measured.policy.profile, embeddingProfile)
  assert.equal(
    measured.policy.minimumCosine,
    semanticReviewDefaults.minimumCosine,
  )
  assert.equal(measured.policy.topK, semanticReviewDefaults.topK)
  const precision =
    measured.truePositives /
    (measured.truePositives +
      measured.hardFalsePositives +
      measured.unrelatedFalsePositives)
  const recall =
    measured.truePositives / (measured.truePositives + measured.falseNegatives)
  assert.equal(measured.precision, precision)
  assert.equal(measured.recall, recall)
  assert.equal(measured.passed, precision >= 0.8 && recall >= 0.6)
  assert.equal(semanticReviewReleased, measured.passed)
})
