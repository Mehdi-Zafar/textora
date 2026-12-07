import assert from 'node:assert/strict'
import { Buffer } from 'node:buffer'
import { randomUUID } from 'node:crypto'
import {
  chmod,
  link,
  lstat,
  mkdir,
  mkdtemp,
  readFile,
  realpath,
  rm,
  symlink,
  writeFile,
} from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import process from 'node:process'
import test from 'node:test'
import {
  LocalBlobStorage,
  maxDocumentBytes,
  StorageError,
} from '../dist/storage.js'

async function fixture(t) {
  const folder = await mkdtemp(
    join(await realpath(tmpdir()), 'textora-storage-'),
  )
  t.after(() => rm(folder, { recursive: true, force: true }))
  const root = join(folder, 'private')
  return { folder, root, storage: new LocalBlobStorage(root) }
}

test('local blobs have generated names, immutable contents and retryable removal', async (t) => {
  const { root, storage } = await fixture(t)
  const id = randomUUID()
  const bytes = Buffer.from('storage fixture')
  const path = join(root, `${id}.blob`)
  assert.equal(await storage.isReady(), true)
  await storage.put(id, bytes)
  if (process.platform !== 'win32') {
    assert.equal((await lstat(root)).mode & 0o777, 0o700)
    assert.equal((await lstat(path)).mode & 0o777, 0o600)
  }
  await assert.rejects(
    storage.put(id, Buffer.from('replacement')),
    StorageError,
  )
  assert.deepEqual(await storage.read(id, bytes.length), bytes)
  await assert.rejects(storage.read(id, bytes.length - 1), StorageError)
  await storage.remove(id)
  await storage.remove(id)
  await assert.rejects(storage.read(id, bytes.length), StorageError)
  await assert.rejects(lstat(path), { code: 'ENOENT' })
})

test('local storage rejects unsafe identifiers, invalid sizes and non-file entries', async (t) => {
  const { root, storage } = await fixture(t)
  const id = randomUUID()
  const bytes = Buffer.from('fixture')
  for (const key of [
    '../outside',
    '..\\outside',
    `${id}.blob`,
    `${id}\n`,
    `${id}/file`,
  ]) {
    await assert.rejects(storage.put(key, bytes), StorageError)
    await assert.rejects(storage.read(key, bytes.length), StorageError)
    await assert.rejects(storage.remove(key), StorageError)
  }
  await assert.rejects(storage.put(id, Buffer.alloc(0)), StorageError)
  await assert.rejects(
    storage.put(id, Buffer.alloc(maxDocumentBytes + 1)),
    StorageError,
  )
  await assert.rejects(storage.read(id, maxDocumentBytes + 1), StorageError)

  const path = join(root, `${id}.blob`)
  await mkdir(path, { recursive: true, mode: 0o700 })
  assert.equal(await storage.isReady(), true)
  await assert.rejects(storage.read(id, bytes.length), StorageError)
  await assert.rejects(storage.remove(id), StorageError)
  assert.equal((await lstat(path)).isDirectory(), true)
})

test('local storage rejects linked objects and redirected roots', async (t) => {
  const { folder, root, storage } = await fixture(t)
  const target = join(folder, 'outside')
  const bytes = Buffer.from('private fixture')
  await writeFile(target, bytes)
  await storage.prepare()
  const hardId = randomUUID()
  await link(target, join(root, `${hardId}.blob`))
  await assert.rejects(storage.read(hardId, bytes.length), StorageError)
  await storage.remove(hardId)
  assert.deepEqual(await readFile(target), bytes)

  const alias = join(folder, 'alias')
  await symlink(root, alias, 'junction')
  const redirected = new LocalBlobStorage(join(alias, 'nested'))
  assert.equal(await redirected.isReady(), false)
  await assert.rejects(redirected.put(randomUUID(), bytes), StorageError)
  await assert.rejects(lstat(join(root, 'nested')), { code: 'ENOENT' })

  if (process.platform !== 'win32') {
    const id = randomUUID()
    await symlink(target, join(root, `${id}.blob`))
    await assert.rejects(storage.read(id, bytes.length), StorageError)
    await storage.remove(id)
    assert.deepEqual(await readFile(target), bytes)
    await chmod(root, 0o755)
    assert.equal(await storage.isReady(), false)
  }
})
