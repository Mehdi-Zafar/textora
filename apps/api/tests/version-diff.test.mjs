import assert from 'node:assert/strict'
import test from 'node:test'
import {
  compareVersionText,
  comparisonTextLimit,
} from '../dist/version-diff.js'

function reconstruct(changes, omit) {
  return changes
    .filter(({ kind }) => kind !== omit)
    .map(({ text }) => text)
    .join('')
}

test('reconstructs both original texts with exact line boundaries and Unicode', () => {
  const before = '📚 Cafe\u0301\r\nPrevious wording.\nTail\n'
  const after = '📚 Cafe\u0301\r\nNew wording.\nTail\nExtra'
  const result = compareVersionText(before, after)
  assert.equal(result.status, 'different')
  assert.equal(result.truncated, false)
  assert.equal(reconstruct(result.changes, 'added'), before)
  assert.equal(reconstruct(result.changes, 'removed'), after)
  assert.deepEqual(
    result.changes.map(({ kind }) => kind),
    ['unchanged', 'removed', 'added', 'unchanged', 'added'],
  )
})

test('distinguishes unavailable text from identical text', () => {
  assert.deepEqual(compareVersionText(null, 'x'), {
    status: 'unavailable',
    truncated: false,
    changes: [],
  })
  const long = 'Repeated text\n'.repeat(3000)
  assert.deepEqual(compareVersionText(long, long), {
    status: 'identical',
    truncated: false,
    changes: [],
  })
})

test('bounds the diff without splitting a surrogate pair or ignoring a later difference', () => {
  const prefix = 'x'.repeat(comparisonTextLimit - 1)
  const result = compareVersionText(prefix + '📚x', prefix + '📚y')
  assert.equal(result.status, 'different')
  assert.equal(result.truncated, true)
  assert.deepEqual(result.changes, [{ kind: 'unchanged', text: prefix }])
  const firstLines = 'line\n'.repeat(200)
  assert.deepEqual(compareVersionText(firstLines + 'x', firstLines + 'y'), {
    status: 'different',
    truncated: true,
    changes: [{ kind: 'unchanged', text: firstLines }],
  })
})
