import assert from 'node:assert/strict'
import { createHash, randomUUID } from 'node:crypto'
import { connectDatabase, databaseReady } from '../dist/database.js'
import { SourceRepository } from '../dist/source-repository.js'

const text = 'A 📚 passage.\r\nAnother passage.'
const title = 'Reading notes'
const firstEnd = text.indexOf('\r')
const secondStart = text.indexOf('Another')
const input = {
  text,
  extractionProfile: 'textora-extraction-v1',
  segmentationProfile: 'paragraph-v1',
  passages: [
    [0, firstEnd],
    [secondStart, text.length],
  ],
  provenance: { origin: 'PASTED_TEXT', title },
}
const hash = (value) => createHash('sha256').update(value).digest('hex')

export async function verifySourceRepository(t, databaseUrl) {
  const database = connectDatabase(databaseUrl)
  t.after(() => database.$disconnect())
  const repository = new SourceRepository(database)
  async function testOwner(name) {
    return (
      await database.user.create({
        data: {
          email: `${name}@example.test`,
          passwordHash: 'disabled-fixture-account',
        },
        select: { id: true },
      })
    ).id
  }
  assert.equal(await databaseReady(database), true)
  const owner = await testOwner('source-owner')
  const other = await testOwner('source-other')
  let sourceId

  await t.test(
    'scopes identical content, provenance and passages to the owner',
    async () => {
      const { source, created } = await repository.create(owner, input)
      sourceId = source.id
      assert.equal(created, true)
      assert.equal(source.textSha256, hash(text))
      assert.equal((await repository.get(owner, sourceId)).text, text)
      const { passages, nextCursor } = await repository.getPassages(
        owner,
        sourceId,
      )
      assert.equal(nextCursor, null)
      assert.deepEqual(
        passages.map(({ startUtf16, endUtf16 }) =>
          text.slice(startUtf16, endUtf16),
        ),
        ['A 📚 passage.', 'Another passage.'],
      )
      assert.equal(await repository.get(other, sourceId), null)
      assert.equal(await repository.getPassages(other, sourceId), null)
      assert.equal(await repository.getProvenance(other, sourceId), null)
      const independent = await repository.create(other, input)
      assert.equal(independent.created, true)
      assert.notEqual(independent.source.id, sourceId)
      assert.equal(independent.source.textSha256, source.textSha256)
      assert.equal(await repository.get(owner, independent.source.id), null)
    },
  )

  await t.test(
    'deduplicates concurrent writes and preserves distinct provenance and profiles',
    async () => {
      const fileSha256 = hash('original file fixture')
      const file = {
        ...input,
        provenance: {
          origin: 'LOCAL_FILE',
          mediaType: 'text/plain',
          title,
          fileSha256,
          license: 'CC BY 4.0',
        },
      }
      const results = await Promise.all([
        repository.create(owner, input),
        repository.create(owner, file),
        repository.create(owner, file),
      ])
      assert.ok(
        results.every(
          ({ source, created }) => source.id === sourceId && !created,
        ),
      )
      const { provenance } = await repository.getProvenance(owner, sourceId)
      assert.equal(provenance.length, 2)
      assert.deepEqual(
        provenance
          .map(({ origin, title, fileSha256, license }) => ({
            origin,
            title,
            fileSha256,
            license,
          }))
          .sort((a, b) => a.origin.localeCompare(b.origin)),
        [
          { origin: 'LOCAL_FILE', title, fileSha256, license: 'CC BY 4.0' },
          { origin: 'PASTED_TEXT', title, fileSha256: null, license: null },
        ],
      )
      const parallel = {
        ...input,
        text: `New ${input.text}`,
        passages: [[0, 3]],
      }
      const competing = await Promise.all([
        repository.create(owner, parallel),
        repository.create(owner, parallel),
      ])
      assert.equal(competing[0].source.id, competing[1].source.id)
      assert.equal(competing.filter(({ created }) => created).length, 1)
      const version = await repository.create(owner, {
        ...input,
        segmentationProfile: 'paragraph-v2',
      })
      assert.equal(version.created, true)
      assert.notEqual(version.source.id, sourceId)
    },
  )

  await t.test(
    'bounds and validates ordered UTF-16 passages before database writes',
    async () => {
      for (const passages of [
        [],
        [[3, 4]],
        [[0, 3]],
        [[0, text.length + 1]],
        [
          [0, 1],
          [0, 1],
        ],
        [
          [4, 5],
          [0, 1],
        ],
      ]) {
        await assert.rejects(repository.create(owner, { ...input, passages }))
      }
      await assert.rejects(
        repository.create(owner, { ...input, text: '\uD800' }),
      )
      const longText = 'x'.repeat(5_001)
      const { source } = await repository.create(owner, {
        ...input,
        text: longText,
        passages: Array.from(longText, (_value, index) => [index, index + 1]),
      })
      const first = await repository.getPassages(owner, source.id)
      assert.equal(first.passages.length, 100)
      assert.equal(first.nextCursor, 99)
      const next = await repository.getPassages(
        owner,
        source.id,
        first.nextCursor,
      )
      assert.equal(next.passages[0].ordinal, 100)
      const tail = await repository.getPassages(owner, source.id, 4_999)
      assert.deepEqual(tail, {
        passages: [{ ordinal: 5_000, startUtf16: 5_000, endUtf16: 5_001 }],
        nextCursor: null,
      })
    },
  )

  await t.test(
    'enforces relational integrity and cascades account removal',
    async () => {
      await assert.rejects(repository.create(randomUUID(), input), {
        code: 'P2003',
      })
      await assert.rejects(
        database.sourcePassage.create({
          data: {
            sourceId: randomUUID(),
            ordinal: 0,
            startUtf16: 0,
            endUtf16: 1,
          },
        }),
        { code: 'P2003' },
      )
      await assert.rejects(
        database.sourcePassage.create({
          data: { sourceId, ordinal: 2, startUtf16: 5, endUtf16: 5 },
        }),
      )
      await database.user.delete({ where: { id: owner } })
      assert.equal(await repository.get(owner, sourceId), null)
      assert.equal(
        await database.sourcePassage.count({ where: { sourceId } }),
        0,
      )
      assert.equal(
        await database.sourceProvenance.count({ where: { sourceId } }),
        0,
      )
      assert.equal(
        await database.sourceDocument.count({ where: { ownerId: other } }),
        1,
      )
    },
  )
}
