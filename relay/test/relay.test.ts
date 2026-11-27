import { test } from 'node:test'
import assert from 'node:assert/strict'
import type { AddressInfo } from 'node:net'
import { summarize, type PveResource } from '../src/summarize.ts'
import { mockResources, mockTasks } from '../src/mock.ts'
import { createServer } from '../src/server.ts'
import type { RelayConfig } from '../src/config.ts'

const GiB = 1024 ** 3

test('summarize groups guests under nodes, skips templates, sorts running first', () => {
  const s = summarize(mockResources(0), mockTasks(0), { now: new Date(0) })
  assert.equal(s.totals.nodes, 3)
  assert.equal(s.totals.nodesOnline, 3)
  assert.equal(s.totals.guests, 9) // the template is excluded
  const pve1 = s.nodes.find(n => n.name === 'pve1')!
  assert.deepEqual(pve1.guests.map(g => g.vmid), [100, 101, 102, 103])
  assert.equal(pve1.guests.at(-1)!.status, 'stopped')
})

test('summarize raises alerts for offline nodes, full storage and failed tasks', () => {
  const s = summarize(mockResources(0), mockTasks(0), { now: new Date(0) })
  const texts = s.alerts.map(a => a.text)
  assert.ok(texts.includes('local-zfs on pve1 91%'))
  assert.ok(texts.includes('Failed vzdump 201 on pve2'))
  assert.ok(!texts.some(t => t.includes('101'))) // the OK backup is not an alert

  const offline: PveResource[] = [{ id: 'node/x', type: 'node', node: 'x', status: 'offline' }]
  const s2 = summarize(offline)
  assert.deepEqual(s2.alerts, [{ level: 'crit', text: 'Node x offline' }])
  assert.equal(s2.totals.nodesOnline, 0)
})

test('summarize ignores old failed tasks and puts crit alerts first', () => {
  const now = new Date('2026-01-02T00:00:00Z')
  const t = now.getTime() / 1000
  const s = summarize(
    [
      { id: 'node/a', type: 'node', node: 'a', status: 'online', cpu: 0.95, maxmem: 10 * GiB, mem: 1 * GiB },
      { id: 'storage/a/s', type: 'storage', node: 'a', storage: 's', status: 'available', disk: 97, maxdisk: 100 },
    ],
    [
      { upid: '1', node: 'a', type: 'vzdump', status: 'err', starttime: t - 48 * 3600 },
      { upid: '2', node: 'a', type: 'vzdump', status: 'WARNINGS: 1', starttime: t - 60 },
    ],
    { now },
  )
  assert.deepEqual(s.alerts, [
    { level: 'crit', text: 's on a 97%' },
    { level: 'warn', text: 'a CPU 95%' },
  ])
})

async function withServer(cfg: Partial<RelayConfig>, fn: (base: string) => Promise<void>) {
  const full: RelayConfig = { host: '127.0.0.1', port: 0, mock: true, allowedOrigins: ['*'], cacheMs: 0, ...cfg }
  const server = createServer(full)
  await new Promise<void>(r => server.listen(0, '127.0.0.1', r))
  const { port } = server.address() as AddressInfo
  try {
    await fn(`http://127.0.0.1:${port}`)
  } finally {
    server.close()
  }
}

test('server serves mock summary with CORS and enforces the relay token', async () => {
  await withServer({ relayToken: 'sekrit' }, async base => {
    const pre = await fetch(`${base}/v1/summary`, { method: 'OPTIONS' })
    assert.equal(pre.status, 204)
    assert.equal(pre.headers.get('access-control-allow-origin'), '*')
    assert.match(pre.headers.get('access-control-allow-headers') ?? '', /Authorization/)

    assert.equal((await fetch(`${base}/v1/summary`)).status, 401)
    assert.equal((await fetch(`${base}/health`)).status, 200)

    const ok = await fetch(`${base}/v1/summary`, { headers: { Authorization: 'Bearer sekrit' } })
    assert.equal(ok.status, 200)
    const body = await ok.json()
    assert.equal(body.source, 'mock')
    assert.equal(body.version, 1)
  })
})

test('server echoes only allowed origins', async () => {
  await withServer({ allowedOrigins: ['http://good'] }, async base => {
    const good = await fetch(`${base}/health`, { headers: { Origin: 'http://good' } })
    assert.equal(good.headers.get('access-control-allow-origin'), 'http://good')
    const bad = await fetch(`${base}/health`, { headers: { Origin: 'http://evil' } })
    assert.equal(bad.headers.get('access-control-allow-origin'), null)
  })
})
