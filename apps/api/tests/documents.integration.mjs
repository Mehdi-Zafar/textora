import assert from 'node:assert/strict'
import { Buffer } from 'node:buffer'
import { randomUUID } from 'node:crypto'
import { lstat, mkdtemp, realpath, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { Router } from 'express'
import request from 'supertest'
import { createApp } from '../dist/app.js'
import { authRoutes } from '../dist/auth.js'
import { connectDatabase } from '../dist/database.js'
import { documentRoutes } from '../dist/document-routes.js'
import { DocumentStore } from '../dist/documents.js'
import { createLogger } from '../dist/logger.js'
import { LocalBlobStorage, StorageError } from '../dist/storage.js'

const origin = 'http://127.0.0.1:5173'
const base = '/v1/documents'
const metadata = { title: '../draft\\notes.txt', mediaType: 'text/plain' }
const bytes = Buffer.from('A private storage fixture.\n')

function urls(document) {
  const details = `${base}/${document.id}`
  return [details, `${details}/versions/${document.version.id}/content`]
}

async function account(api, email) {
  const credentials = {
    email,
    password: 'Password for storage integration tests',
  }
  await api
    .post('/v1/auth/register')
    .set('Origin', origin)
    .send(credentials)
    .expect(202)
  const login = await api
    .post('/v1/auth/login')
    .set('Origin', origin)
    .send(credentials)
    .expect(200)
  return {
    id: login.body.user.id,
    cookie: login.headers['set-cookie'][0].split(';')[0],
  }
}

export async function verifyDocumentStorage(t, databaseUrl) {
  const database = connectDatabase(databaseUrl)
  t.after(() => database.$disconnect())
  const root = await mkdtemp(
    join(await realpath(tmpdir()), 'textora-documents-'),
  )
  t.after(() => rm(root, { recursive: true, force: true }))
  const local = new LocalBlobStorage(root)
  const storage = {
    put: (id, data) => local.put(id, data),
    read: (id, size) => local.read(id, size),
    remove: (id) => local.remove(id),
  }
  const documents = new DocumentStore(database, storage)
  const extracted = []
  async function extract(mediaType, data) {
    extracted.push({ mediaType, data: data.toString('utf8') })
    const profile = 'textora-extraction-v1'
    if (data.toString() === 'invalid fixture')
      return { profile, status: 'invalid' }
    if (data.toString() === 'large fixture') return { profile, status: 'limit' }
    return {
      profile,
      status: 'ready',
      text: data.toString(),
      normalizedText: 'hello',
      mapping: [],
      paragraphs: [],
      sentences: [],
      pages: [],
      headings: [],
      quotations: [],
      citations: [],
      bibliography: null,
      statistics: { words: 1, characters: data.toString().length },
    }
  }
  const lines = []
  const logger = createLogger('info', { write: (line) => lines.push(line) })
  const routes = Router()
    .use('/v1/auth', await authRoutes(database, origin))
    .use(base, documentRoutes(database, storage, origin, extract))
  const api = request(createApp(logger, routes))
  const owner = await account(api, 'document-owner@example.test')
  const other = await account(api, 'other-document-owner@example.test')
  const owned = (operation) => operation.set('Cookie', owner.cookie)
  const remove = (url, cookie = owner.cookie) =>
    api.delete(url).set('Cookie', cookie).set('Origin', origin)

  await t.test(
    'stores metadata and immutable versions and verifies ownership and nested IDs',
    async () => {
      const first = await documents.create(owner.id, metadata, bytes)
      const second = await documents.create(owner.id, metadata, bytes)
      const [details, content] = urls(first)
      assert.notEqual(first.id, second.id)
      assert.notEqual(first.version.id, second.version.id)
      assert.equal(first.version.number, 1)
      const version = await database.documentVersion.findUniqueOrThrow({
        where: { id: first.version.id },
      })
      assert.equal(version.documentId, first.id)
      assert.match(version.sha256, /^[a-f0-9]{64}$/)
      await assert.rejects(
        database.documentVersion.create({
          data: {
            documentId: first.id,
            number: 1,
            mediaType: metadata.mediaType,
            sizeBytes: bytes.length,
            sha256: version.sha256,
          },
        }),
        { code: 'P2002' },
      )

      await api.get(details).expect(401)
      await api.get(content).expect(401)
      await api.delete(details).set('Origin', origin).expect(401)
      await api.get(details).set('Cookie', other.cookie).expect(404)
      await api.get(content).set('Cookie', other.cookie).expect(404)
      await remove(details, other.cookie).expect(404)
      await owned(
        api.get(`${details}/versions/${second.version.id}/content`),
      ).expect(404)
      await owned(
        api.get(`${details}/versions/not-a-generated-id/content`),
      ).expect(404)
      await owned(api.get(`${base}/%GG`)).expect(400)
      await owned(api.delete(details)).expect(403)

      const response = await owned(api.get(details)).expect(200)
      assert.deepEqual(
        response.body.document,
        JSON.parse(JSON.stringify(first)),
      )
      const download = await owned(api.get(content))
        .expect(200)
        .expect('Cache-Control', 'no-store')
        .expect('X-Content-Type-Options', 'nosniff')
        .expect('Content-Type', 'application/octet-stream')
        .expect('Content-Disposition', 'attachment; filename="document"')
      assert.deepEqual(download.body, bytes)
      await owned(api.head(content))
        .expect('Content-Length', String(bytes.length))
        .expect(200)

      await remove(details).expect(204)
      await remove(details).expect(404)
      await owned(api.get(details)).expect(404)
      await owned(api.get(content)).expect(404)
      assert.equal(
        await database.documentVersion.count({
          where: { documentId: first.id },
        }),
        0,
      )
      await assert.rejects(lstat(join(root, `${first.version.id}.blob`)), {
        code: 'ENOENT',
      })
      await owned(api.get(urls(second)[1])).expect(200)
    },
  )

  await t.test(
    'keeps staged content private until the write succeeds and cleans up failed writes',
    async () => {
      const started = Promise.withResolvers()
      const release = Promise.withResolvers()
      const stagedStore = new DocumentStore(database, {
        ...storage,
        async put(id, data) {
          await local.put(id, data)
          started.resolve(id)
          await release.promise
        },
      })
      const pending = stagedStore.create(owner.id, metadata, bytes)
      try {
        const id = await Promise.race([
          started.promise,
          pending.then(({ version }) => version.id),
        ])
        const version = await database.documentVersion.findUniqueOrThrow({
          where: { id },
        })
        const [details, content] = urls({ id: version.documentId, version })
        await owned(api.get(details)).expect(404)
        await owned(api.get(content)).expect(404)
        await remove(details).expect(404)
      } finally {
        release.resolve()
        await pending
      }
      await owned(api.get(urls(await pending)[1])).expect(200)

      let failedId
      const failingStore = new DocumentStore(database, {
        ...storage,
        async put(id, data) {
          failedId = id
          await local.put(id, data)
          throw new StorageError()
        },
      })
      await assert.rejects(
        failingStore.create(owner.id, metadata, bytes),
        StorageError,
      )
      assert.ok(failedId)
      assert.equal(
        await database.documentVersion.count({ where: { id: failedId } }),
        0,
      )
      await assert.rejects(lstat(join(root, `${failedId}.blob`)), {
        code: 'ENOENT',
      })
      await assert.rejects(
        documents.create(owner.id, metadata, Buffer.alloc(0)),
        RangeError,
      )
    },
  )

  await t.test(
    'fails closed on missing or changed bytes and resumes a failed deletion',
    async () => {
      const document = await documents.create(owner.id, metadata, bytes)
      const [details, content] = urls(document)
      const path = join(root, `${document.version.id}.blob`)
      await writeFile(path, Buffer.alloc(bytes.length, 'x'))
      await owned(api.get(content)).expect(503)
      await local.remove(document.version.id)
      await owned(api.get(content)).expect(503)
      await local.put(document.version.id, bytes)

      storage.remove = async () => {
        throw new StorageError()
      }
      try {
        await remove(details).expect(503)
        await owned(api.get(details)).expect(404)
        await owned(api.get(content)).expect(404)
        await remove(details, other.cookie).expect(404)
        assert.equal(
          (
            await database.document.findUniqueOrThrow({
              where: { id: document.id },
            })
          ).state,
          'DELETING',
        )
        assert.equal((await lstat(path)).isFile(), true)
      } finally {
        storage.remove = (id) => local.remove(id)
      }
      await remove(details).expect(204)
      await assert.rejects(lstat(path), { code: 'ENOENT' })
      assert.ok(lines.some((line) => line.includes('STORAGE_UNAVAILABLE')))
      for (const sensitive of [root, metadata.title, bytes.toString().trim()]) {
        assert.ok(!lines.join('').includes(sensitive))
      }
    },
  )

  await t.test(
    'validates uploads before persistence and protects previews and rename',
    async () => {
      const upload = () => owned(api.post(base)).set('Origin', origin)
      await api
        .post(base)
        .set('Origin', origin)
        .send({ title: 'Guest', text: 'private' })
        .expect(401)
      await owned(api.post(base))
        .send({ title: 'No origin', text: 'private' })
        .expect(403)
      await upload().type('text').send('unrecognized request').expect(415)
      await upload()
        .attach('file', Buffer.from('Mismatched metadata'), {
          filename: 'draft.pdf',
          contentType: 'text/plain',
        })
        .expect(415)
      await upload()
        .attach('file', Buffer.from('private'), 'draft.exe')
        .expect(415)
      await upload()
        .attach('file', Buffer.from('a'), 'a.txt')
        .attach('file', Buffer.from('b'), 'b.txt')
        .expect(400)
      await upload()
        .attach('file', Buffer.alloc(10 * 1024 * 1024 + 1, 'a'), 'large.txt')
        .expect(413)
      assert.equal(extracted.length, 0)
      await upload()
        .attach('file', Buffer.from('invalid fixture'), 'invalid.txt')
        .expect(422)
      await upload()
        .send({ title: 'Large extraction', text: 'large fixture' })
        .expect(413)
      const accepted = await upload()
        .attach('file', Buffer.from('Hello from a TXT file.'), 'sample.txt')
        .expect(201)
      const document = accepted.body.document
      const [details, content] = urls(document)
      const preview = content.replace(/content$/, 'preview')
      assert.equal(accepted.headers.location, details)
      assert.deepEqual(extracted.at(-1), {
        mediaType: 'text/plain',
        data: 'Hello from a TXT file.',
      })
      await api.get(preview).expect(401)
      await api.get(preview).set('Cookie', other.cookie).expect(404)
      await api
        .patch(details)
        .set('Cookie', other.cookie)
        .set('Origin', origin)
        .send({ title: 'Forbidden' })
        .expect(404)
      await owned(api.patch(details))
        .send({ title: 'Missing origin' })
        .expect(403)
      await owned(api.patch(details))
        .set('Origin', origin)
        .send({ title: '  Renamed  ' })
        .expect(200)
      await owned(api.get(preview)).expect(200, {
        preview: {
          status: 'ready',
          text: 'Hello from a TXT file.',
          pages: [],
          statistics: { words: 1, characters: 22 },
        },
      })
      const saved = await database.documentExtraction.findUniqueOrThrow({
        where: { versionId: document.version.id },
      })
      assert.equal(saved.profile, 'textora-extraction-v1')
      await remove(details).expect(204)
      await owned(api.get(preview)).expect(404)
      assert.equal(
        await database.documentExtraction.count({
          where: { versionId: document.version.id },
        }),
        0,
      )
    },
  )

  await t.test(
    'paginates stable owner-scoped results and searches for literal titles',
    async () => {
      const ids = []
      for (let index = 0; index < 26; index++) {
        const created = await documents.create(
          owner.id,
          { ...metadata, title: `PhaseB library ${index}` },
          bytes,
        )
        ids.push(created.id)
      }
      await documents.create(
        other.id,
        { ...metadata, title: 'PhaseB library private other' },
        bytes,
      )
      const special = await documents.create(
        owner.id,
        { ...metadata, title: 'A 100%_complete title' },
        bytes,
      )
      await api.get(base).expect(401)
      await owned(api.get(base)).query({ cursor: 'invalid' }).expect(400)
      const first = await owned(api.get(base))
        .query({ q: 'phaseb LIBRARY' })
        .expect(200)
      assert.equal(first.body.documents.length, 25)
      const cursor = first.body.nextCursor
      assert.equal(typeof cursor, 'string')
      const removedFromFirst = first.body.documents.at(-1).id
      await remove(`${base}/${removedFromFirst}`).expect(204)
      const second = await owned(api.get(base))
        .query({ q: 'phaseb LIBRARY', cursor })
        .expect(200)
      assert.equal(second.body.nextCursor, null)
      assert.deepEqual(
        new Set(
          [...first.body.documents, ...second.body.documents].map(
            ({ id }) => id,
          ),
        ),
        new Set(ids),
      )
      const result = await owned(api.get(base)).query({ q: '%_' }).expect(200)
      assert.deepEqual(
        result.body.documents.map(({ id }) => id),
        [special.id],
      )
    },
  )

  await t.test(
    'rechecks readiness after reading and refuses access after session revocation',
    async () => {
      const document = await documents.create(owner.id, metadata, bytes)
      const [details, content] = urls(document)
      storage.read = async (id, size) => {
        const data = await local.read(id, size)
        await remove(details).expect(204)
        return data
      }
      try {
        await owned(api.get(content)).expect(404)
      } finally {
        storage.read = (id, size) => local.read(id, size)
      }
      await owned(api.post('/v1/auth/logout')).set('Origin', origin).expect(204)
      await owned(api.get(`${base}/${randomUUID()}`)).expect(401)
    },
  )
}
