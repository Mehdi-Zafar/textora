import assert from 'node:assert/strict'
import { Buffer } from 'node:buffer'
import { randomBytes } from 'node:crypto'
import { Router } from 'express'
import request from 'supertest'
import { createApp } from '../dist/app.js'
import { authRoutes } from '../dist/auth.js'
import { connectDatabase } from '../dist/database.js'
import { createUploadHandlers } from '../dist/document-upload.js'
import { createLogger } from '../dist/logger.js'
import { sourceRoutes } from '../dist/source-routes.js'

const origin = 'http://127.0.0.1:5173'
const base = '/v1/sources'
const example = '📚 Café systems.\n\nA different paragraph about birds.'

function extract(_mediaType, bytes) {
  const text = bytes.toString('utf8')
  const profile = 'textora-extraction-v1'
  if (!text.trim()) return { status: 'empty', profile }
  if (text === 'invalid fixture') return { status: 'invalid', profile }
  let start = 0
  const paragraphs = text.split('\n\n').map((paragraph) => {
    const span = [start, start + paragraph.length]
    start = span[1] + 2
    return span
  })
  return { status: 'ready', profile, text, paragraphs }
}

async function account(api, label) {
  const body = {
    email: `${label}@example.test`,
    password: randomBytes(24).toString('base64url'),
  }
  await api
    .post('/v1/auth/register')
    .set('Origin', origin)
    .send(body)
    .expect(202)
  const signedIn = await api
    .post('/v1/auth/login')
    .set('Origin', origin)
    .send(body)
    .expect(200)
  return signedIn.headers['set-cookie'][0].split(';')[0]
}

export async function verifySourceIndex(t, databaseUrl) {
  const database = connectDatabase(databaseUrl)
  t.after(() => database.$disconnect())
  const router = Router()
    .use('/v1/auth', await authRoutes(database, origin))
    .use(base, sourceRoutes(database, origin, createUploadHandlers(extract)))
  const api = request(createApp(createLogger('silent'), router))
  const owner = await account(api, 'index-owner')
  const other = await account(api, 'index-other')
  const post = (path = base, cookie = owner) =>
    api.post(path).set('Cookie', cookie).set('Origin', origin)
  const get = (path = base, cookie = owner) =>
    api.get(path).set('Cookie', cookie)
  let resource
  let sourceId

  await t.test(
    'imports explicit sources, deduplicates uploads, and lists selectable IDs',
    async () => {
      await api
        .post(base)
        .set('Origin', origin)
        .send({ title: 'Notes', text: example })
        .expect(401)
      await api
        .post(base)
        .set('Cookie', owner)
        .send({ title: 'Notes', text: example })
        .expect(403)
      await post()
        .send({ title: 'Notes', text: example, ownerId: 'forged' })
        .expect(400)
      await post().send({ title: 'Empty', text: '   ' }).expect(422)
      await post()
        .attach('file', Buffer.from('invalid fixture'), 'invalid.txt')
        .expect(422)
      const created = await post()
        .send({ title: 'Notes', text: example })
        .expect(201)
      sourceId = created.body.sourceId
      resource = `${base}/${sourceId}`
      assert.equal(created.headers.location, resource)
      const repeated = await post()
        .attach('file', Buffer.from(example), 'reference.txt')
        .field('license', 'CC BY 4.0')
        .expect(200)
      assert.deepEqual(repeated.body, { sourceId, created: false })
      assert.equal(
        await database.sourceProvenance.count({ where: { sourceId } }),
        2,
      )
      const list = await get().expect(200)
      assert.deepEqual(
        list.body.sources.map((source) => source.id),
        [sourceId],
      )
      const selected = await get(resource).expect(200)
      assert.equal(selected.body.source.indexProfile, 'unicode-words-v1')
      assert.equal(selected.body.source.provenance[0].title, 'Notes')
      assert.equal(selected.body.source.text, undefined)
      await get(base, other).expect(200, { sources: [], nextCursor: null })
      await get(resource, other).expect(404)
      await get(`${resource}/passages?q=café`, other).expect(404)
      await post(`${resource}/rebuild`, other).expect(404)
    },
  )

  await t.test(
    'retrieves passage ranges and rebuilds the lexical index from stored text',
    async () => {
      const search = `${resource}/passages`
      const matching = await get(search)
        .query({ q: 'CAFE\u0301 systems systems' })
        .expect(200)
      const [passage] = matching.body.passages
      assert.equal(
        example.slice(passage.startUtf16, passage.endUtf16),
        '📚 Café systems.',
      )
      assert.equal(matching.body.passages.length, 1)
      for (const q of ['café birds', 'unknown', '!!!']) {
        await get(search)
          .query({ q })
          .expect(200, { passages: [], nextCursor: null })
      }
      await get(search)
        .query({ q: 'café', cursor: '0' })
        .expect(200, { passages: [], nextCursor: null })
      await database.sourcePassage.updateMany({
        where: { sourceId },
        data: { terms: [] },
      })
      await get(search)
        .query({ q: 'café' })
        .expect(200, { passages: [], nextCursor: null })
      await api.post(`${resource}/rebuild`).set('Cookie', owner).expect(403)
      await post(`${resource}/rebuild`).expect(204)
      await get(search)
        .query({ q: 'CAFE\u0301 systems systems' })
        .expect(200, matching.body)
    },
  )

  await t.test(
    'keeps unindexed sources out of selection and repairs them on retry',
    async () => {
      await database.sourceDocument.update({
        where: { id: sourceId },
        data: { indexProfile: null },
      })
      await get(resource).expect(404)
      await get().expect(200, { sources: [], nextCursor: null })
      await post()
        .send({ title: 'Notes', text: example })
        .expect(200, { sourceId, created: false })
      await get(resource).expect(200)
    },
  )
}
