import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import { Router } from 'express'
import request from 'supertest'
import { deployMigrations } from '../../../tests/infrastructure/migrate.mjs'
import { createApp } from '../dist/app.js'
import { authRoutes } from '../dist/auth.js'
import { connectDatabase, databaseReady } from '../dist/database.js'
import { createLogger } from '../dist/logger.js'

const testOrigin = 'http://127.0.0.1:5173'
const credentials = {
  email: 'reader@example.test',
  password: 'testing a long password',
}
const other = { ...credentials, email: 'author@example.test' }

async function appWithAccounts(database, origin = testOrigin) {
  const routes = Router().use('/v1/auth', await authRoutes(database, origin))
  return request(
    createApp(
      createLogger('silent'),
      routes,
      database ? () => databaseReady(database) : undefined,
    ),
  )
}

function post(api, path, origin = testOrigin) {
  return api.post(`/v1/auth/${path}`).set('Origin', origin)
}

function cookie(response) {
  return response.headers['set-cookie'][0].split(';')[0]
}

function digest(cookieValue) {
  return createHash('sha256')
    .update(cookieValue.slice(cookieValue.indexOf('=') + 1))
    .digest('hex')
}

export async function verifyAuthentication(t, databaseUrl) {
  const unmigrated = connectDatabase(databaseUrl)
  try {
    const initial = await appWithAccounts(unmigrated)
    await initial.get('/health/live').expect(200)
    await initial.get('/health/ready').expect(503)
  } finally {
    await unmigrated.$disconnect()
  }
  await (await appWithAccounts(undefined)).get('/v1/auth/me').expect(503)

  deployMigrations(databaseUrl)
  deployMigrations(databaseUrl)
  const database = connectDatabase(databaseUrl)
  t.after(() => database.$disconnect())
  const api = await appWithAccounts(database)
  await api.get('/health/ready').expect(200)

  await t.test(
    'validates payloads and rejects writes from unapproved origins',
    async () => {
      await api.get('/v1/auth/me').expect(401)
      await api.post('/v1/auth/register').send(credentials).expect(403)
      await post(api, 'register', 'https://other.example.test')
        .send(credentials)
        .expect(403)
      await post(api, 'register')
        .send({ ...credentials, password: 'short' })
        .expect(400)
      await post(api, 'register').type('json').send('{').expect(400)
      await post(api, 'register').type('text').send('unexpected').expect(415)
      await post(api, 'register')
        .send({ ...credentials, extra: 'x'.repeat(4200) })
        .expect(413)
    },
  )

  await t.test(
    'normalizes accounts, hashes passwords, and keeps failure responses uniform',
    async () => {
      const created = await post(api, 'register')
        .send({ ...credentials, email: ' Reader@Example.Test ' })
        .expect(202)
      const duplicate = await post(api, 'register')
        .send({
          ...credentials,
          password: other.password + ' accept no changes',
        })
        .expect(202)
      assert.equal(created.text, duplicate.text)
      assert.equal(created.headers['set-cookie'], undefined)
      const account = await database.user.findUniqueOrThrow({
        where: { email: credentials.email },
      })
      assert.match(account.passwordHash, /^\$argon2id\$/)
      assert.notEqual(account.passwordHash, credentials.password)
      assert.equal(await database.user.count(), 1)
      const wrong = await post(api, 'login')
        .send({ ...credentials, password: 'test incorrect password' })
        .expect(401)
      const missing = await post(api, 'login').send(other).expect(401)
      assert.equal(wrong.body.error.code, missing.body.error.code)
      assert.equal(wrong.body.error.message, missing.body.error.message)
    },
  )

  await t.test(
    'rotates, expires, and revokes sessions with account scope',
    async () => {
      const first = await post(api, 'login').send(credentials).expect(200)
      const firstCookie = cookie(first)
      assert.match(first.headers['set-cookie'][0], /HttpOnly/)
      assert.match(first.headers['set-cookie'][0], /SameSite=Lax/)
      assert.deepEqual(Object.keys(first.body.user).sort(), ['email', 'id'])
      await api
        .get('/v1/auth/me')
        .set('Cookie', firstCookie)
        .expect(200, first.body)
      const recorded = await database.session.findUniqueOrThrow({
        where: { tokenHash: digest(firstCookie) },
      })
      assert.equal(recorded.userId, first.body.user.id)
      assert.equal(
        JSON.stringify(recorded).includes(firstCookie.split('=')[1]),
        false,
      )

      const second = await post(api, 'login')
        .set('Cookie', firstCookie)
        .send(credentials)
        .expect(200)
      const secondCookie = cookie(second)
      assert.notEqual(secondCookie, firstCookie)
      await api.get('/v1/auth/me').set('Cookie', firstCookie).expect(401)
      await post(api, 'logout', 'https://other.example.test')
        .set('Cookie', secondCookie)
        .expect(403)
      await api.get('/v1/auth/me').set('Cookie', secondCookie).expect(200)
      await database.session.update({
        where: { tokenHash: digest(secondCookie) },
        data: { expiresAt: new Date(0) },
      })
      await api.get('/v1/auth/me').set('Cookie', secondCookie).expect(401)

      const deviceA = cookie(
        await post(api, 'login').send(credentials).expect(200),
      )
      const deviceB = cookie(
        await post(api, 'login').send(credentials).expect(200),
      )
      await post(api, 'register').send(other).expect(202)
      const otherCookie = cookie(
        await post(api, 'login').send(other).expect(200),
      )
      const logout = await post(api, 'logout')
        .set('Cookie', deviceA)
        .expect(204)
      assert.match(logout.headers['set-cookie'][0], /^textora_session=;/)
      await api.get('/v1/auth/me').set('Cookie', deviceA).expect(401)
      await api.get('/v1/auth/me').set('Cookie', deviceB).expect(200)
      await post(api, 'logout-all').set('Cookie', deviceA).expect(401)
      const deviceC = cookie(
        await post(api, 'login').send(credentials).expect(200),
      )
      await post(api, 'logout-all').set('Cookie', deviceB).expect(204)
      await api.get('/v1/auth/me').set('Cookie', deviceB).expect(401)
      await api.get('/v1/auth/me').set('Cookie', deviceC).expect(401)
      await api.get('/v1/auth/me').set('Cookie', otherCookie).expect(200)
    },
  )

  await t.test(
    'sets a host-only secure cookie for HTTPS and limits credential requests',
    async () => {
      const httpsOrigin = 'https://textora.example.test'
      const httpsApi = await appWithAccounts(database, httpsOrigin)
      const login = await post(httpsApi, 'login', httpsOrigin)
        .send(credentials)
        .expect(200)
      const header = login.headers['set-cookie'][0]
      assert.match(header, /^__Host-textora_session=/)
      assert.match(header, /; Path=\/;/)
      assert.match(header, /; HttpOnly;/)
      assert.match(header, /; Secure;/)
      assert.doesNotMatch(header, /; Domain=/)
      for (let index = 0; index < 19; index++) {
        await post(httpsApi, 'login', httpsOrigin).send({}).expect(400)
      }
      await post(httpsApi, 'login', httpsOrigin).send({}).expect(429)
    },
  )
}
