import assert from 'node:assert/strict'
import { connectDatabase } from '../dist/database.js'
import { discoveryQuota } from '../dist/discovery-quota.js'
import { deployMigrations } from '../../../tests/infrastructure/migrate.mjs'

export async function verifyDiscoveryQuota(t, databaseUrl) {
  deployMigrations(databaseUrl)
  const database = connectDatabase(databaseUrl)
  const other = connectDatabase(databaseUrl)
  t.after(() => Promise.all([database.$disconnect(), other.$disconnect()]))
  const start = Date.UTC(2026, 11, 18)
  let now = start
  const provider = 'openalex'
  const first = discoveryQuota(database, () => now)
  const second = discoveryQuota(other, () => now)
  const find = () =>
    database.discoveryQuota.findUniqueOrThrow({ where: { provider } })

  const simultaneous = await Promise.all([
    first(provider, 20, 10),
    second(provider, 20, 10),
  ])
  assert.equal(simultaneous.filter(Boolean).length, 1)
  assert.equal((await find()).spent, 10)

  const settle = simultaneous.find(Boolean)
  await settle(8, 5000)
  assert.equal((await find()).spent, 8)
  now += 4999
  assert.equal(await second(provider, 20, 10), undefined)
  now += 1
  const interrupted = await second(provider, 20, 10)
  assert.equal(typeof interrupted, 'function')
  assert.equal((await find()).spent, 18)
  now += 25_000
  assert.equal(await first(provider, 20, 10), undefined)
  assert.equal((await find()).spent, 18)

  now = start + 86_400_000
  const renewed = await first(provider, 20, 10)
  assert.equal(typeof renewed, 'function')
  assert.equal((await find()).spent, 10)
  await interrupted(0, 0)
  assert.equal((await find()).spent, 10)
  await renewed(10, 0)
  assert.equal(await second(provider, 20, 10), undefined)
  now += 1000
  assert.equal(typeof (await second(provider, 20, 10)), 'function')
}
