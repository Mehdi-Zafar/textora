import assert from 'node:assert/strict'
import { Buffer } from 'node:buffer'
import { Readable } from 'node:stream'
import test from 'node:test'
import {
  publicAddress,
  publicRetrieval,
  SourceResponseError,
} from '../dist/public-retrieval.js'

const { AbortController } = globalThis
const target = 'https://research.example.test/paper.xml'
const publicIP = { address: '1.1.1.1', family: 4 }
const privateIP = { address: '10.0.0.1', family: 4 }
const approved = (url) => url.hostname.endsWith('.example.test')
const signal = () => new AbortController().signal
const bytes = Buffer.from('<article/>')
const response = (status = 200, headers = {}, contents = bytes) =>
  Object.assign(Readable.from([contents]), {
    statusCode: status,
    headers: { 'content-type': 'application/xml', ...headers },
  })

test('public retrieval classifies IPv4 and IPv6 special-use ranges conservatively', () => {
  for (const address of [
    '127.0.0.1',
    '10.0.0.1',
    '192.168.1.1',
    '100.64.1.1',
    '169.254.1.1',
    '192.0.2.1',
    '192.31.196.1',
    '224.0.0.1',
  ])
    assert.equal(publicAddress(address, 4), false)
  for (const address of [
    '::1',
    '::ffff:127.0.0.1',
    'fc00::1',
    'fe80::1',
    '2001:db8::1',
    '2002::1',
    '2620:4f:8000::1',
  ])
    assert.equal(publicAddress(address, 6), false)
  assert.equal(publicAddress(publicIP.address, 4), true)
  assert.equal(publicAddress('2606:4700::1111', 6), true)
  assert.equal(publicAddress(publicIP.address, 6), false)
})

test('retrieval validates trusted HTTPS targets before resolving any addresses', async () => {
  const retrieve = publicRetrieval(
    async () => assert.fail('Destination must be checked before DNS'),
    async () => assert.fail('No connection is allowed'),
  )
  for (const url of [
    'http://research.example.test/paper.xml',
    'https://research.example.test:8443/paper.xml',
    'https://other.invalid/paper.xml',
    'https://user@research.example.test/paper.xml',
    'https://[::1]/paper.xml',
  ])
    await assert.rejects(
      retrieve(url, approved, signal()),
      /destination denied/u,
    )
})

test('retrieval rejects an entire mixed-address answer before connecting', async () => {
  const retrieve = publicRetrieval(
    async () => [publicIP, privateIP],
    async () => assert.fail(),
  )
  await assert.rejects(retrieve(target, approved, signal()), /address denied/u)
})

test('retrieval verifies each redirect and pins a checked address for each connection', async () => {
  const hosts = []
  const endpoints = []
  const retrieve = publicRetrieval(
    async (hostname) => {
      hosts.push(hostname)
      return [publicIP]
    },
    async (url, address) => {
      assert.deepEqual(address, publicIP)
      endpoints.push(url.href)
      return endpoints.length === 1
        ? response(302, { location: 'https://archive.example.test/paper.xml' })
        : response()
    },
  )
  assert.deepEqual(await retrieve(target, approved, signal()), bytes)
  assert.deepEqual(hosts, ['research.example.test', 'archive.example.test'])
  assert.equal(endpoints.length, 2)
  const denied = publicRetrieval(
    async () => [publicIP],
    async () =>
      response(302, { location: 'https://external.invalid/paper.xml' }),
  )
  await assert.rejects(
    denied(target, approved, signal()),
    /destination denied/u,
  )
  const loop = publicRetrieval(
    async () => [publicIP],
    async () => response(302, { location: '/paper.xml' }),
  )
  await assert.rejects(loop(target, approved, signal()), /redirect limit/u)
})

test('retrieval rejects unsupported data, compression, and incomplete or oversized XML', async () => {
  for (const fixture of [
    response(404),
    response(200, { 'content-type': 'text/html' }),
    response(200, { 'content-encoding': 'gzip' }),
    response(200, { 'content-length': '2097153' }),
    response(200, { 'content-length': '20' }),
    response(200, {}, Buffer.alloc(2_097_153)),
  ]) {
    const retrieve = publicRetrieval(
      async () => [publicIP],
      async () => fixture,
    )
    await assert.rejects(retrieve(target, approved, signal()))
    assert.equal(fixture.destroyed, true)
  }
})

test('retrieval cancellation stops DNS work from opening a connection', async () => {
  const controller = new AbortController()
  const retrieve = publicRetrieval(
    async () => new Promise(() => {}),
    async () => assert.fail(),
  )
  const pending = retrieve(target, approved, controller.signal)
  controller.abort()
  await assert.rejects(pending, { name: 'AbortError' })
})

test('retrieval reports HTTP cooldown without reading the error body', async () => {
  const fixture = response(429, { 'retry-after': '4' })
  const retrieve = publicRetrieval(
    async () => [publicIP],
    async () => fixture,
  )
  await assert.rejects(
    retrieve(target, approved, signal()),
    (error) =>
      error instanceof SourceResponseError &&
      error.httpStatus === 429 &&
      error.retryAfterMs === 4000,
  )
  assert.equal(fixture.destroyed, true)
})
