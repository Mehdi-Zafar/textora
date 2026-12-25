import assert from 'node:assert/strict'
import test from 'node:test'
import { readCitationData } from '../dist/citation-data.js'

test('reads both saved extraction profiles and preserves wrapped UTF-16 ranges', () => {
  const examples = [
    ['ieee-apa-citations-v1', '[1]'],
    ['ieee-apa-citations-v2', '[1,\r\n p. 5]'],
  ]
  for (const [profile, original] of examples) {
    const text = `📚 ${original}`
    const data = readCitationData(
      {
        profile,
        citations: [
          {
            form: 'numbered',
            range: [3, text.length],
            targets: [{ kind: 'numbered', first: 1, last: 1 }],
          },
        ],
        references: [],
        bibliographySection: null,
        truncated: false,
      },
      text,
    )
    assert.equal(data.profile, profile)
    assert.equal(text.slice(...data.citations[0].range), original)
  }
})
