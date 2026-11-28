import { test } from 'node:test'
import assert from 'node:assert/strict'
import type { AddressInfo } from 'node:net'
import { summarize, type PveResource } from '../src/summarize.ts'
import { CYCLE_ORDER, SCENARIOS, mockResources, mockTasks, resolveScenario } from '../src/mock.ts'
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
  assert.ok(texts.includes('Backup failed: 201 home-assistant'))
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
  const full: RelayConfig = { host: '127.0.0.1', port: 0, mock: true, mockScenario: 'homelab', mockCycleSec: 30, allowedOrigins: ['*'], cacheMs: 0, ...cfg }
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

// ---------- mock scenarios ----------

const NOW = Date.parse('2026-11-26T20:00:00Z')
const run = (name: string) => {
  const { resources, tasks } = SCENARIOS[name].build(NOW)
  return summarize(resources, tasks, { now: new Date(NOW), source: 'mock' })
}
const alertTexts = (name: string) => run(name).alerts.map(a => `${a.level}: ${a.text}`)

test('scenario healthy has no alerts', () => {
  assert.deepEqual(alertTexts('healthy'), [])
})

test('scenario homelab: full pool and failed backup, running backup is not an alert', () => {
  assert.deepEqual(alertTexts('homelab'), ['warn: local-zfs on pve1 91%', 'warn: Backup failed: 201 home-assistant'])
})

test('scenario node-down: node offline, its guests not running', () => {
  const s = run('node-down')
  assert.deepEqual(alertTexts('node-down'), ['crit: Node pve3 offline'])
  assert.equal(s.totals.nodesOnline, 2)
  assert.deepEqual(s.nodes.find(n => n.name === 'pve3')!.guests.map(g => g.status), ['unknown', 'unknown'])
})

test('scenario guest-crash: HA error first, then repeated failed starts merged', () => {
  assert.deepEqual(alertTexts('guest-crash'), [
    'crit: HA error: 100 truenas',
    'warn: Start failed: 101 jellyfin (x2)',
  ])
  const jf = run('guest-crash').nodes[0].guests.find(g => g.vmid === 101)!
  assert.equal(jf.status, 'stopped')
})

test('scenario backup-running: locks, no alerts', () => {
  const s = run('backup-running')
  assert.deepEqual(s.alerts, [])
  const locks = s.nodes.flatMap(n => n.guests).filter(g => g.lock).map(g => `${g.vmid}:${g.lock}`)
  assert.deepEqual(locks, ['100:backup', '102:backup', '201:snapshot'])
})

test('scenario overloaded: CPU, RAM and storage alerts, crit first', () => {
  const a = alertTexts('overloaded')
  assert.equal(a[0], 'crit: local-zfs on pve1 97%')
  assert.ok(a.some(t => /^warn: pve1 CPU 9\d%$/.test(t)), a.join())
  assert.ok(a.includes('warn: pve1 RAM 94%'))
  assert.ok(a.includes('warn: local-lvm on pve2 88%'))
})

test('scenario big: 24 guests on pve1', () => {
  assert.equal(run('big').nodes[0].guests.length, 24)
})

test('scenarios unreachable and flaky throw like a dead Proxmox', () => {
  assert.throws(() => SCENARIOS.unreachable.build(NOW), /ETIMEDOUT/)
  const outcomes = [0, 15, 30].map(sec => {
    try { SCENARIOS.flaky.build(sec * 1000); return 'ok' } catch { return 'fail' }
  })
  assert.deepEqual(outcomes, ['ok', 'ok', 'fail'])
})

test('cycle rotates through scenarios', () => {
  assert.equal(resolveScenario('cycle', 0, 30).name, CYCLE_ORDER[0])
  assert.equal(resolveScenario('cycle', 31_000, 30).name, CYCLE_ORDER[1])
  assert.equal(resolveScenario('cycle', 30_000 * CYCLE_ORDER.length, 30).name, CYCLE_ORDER[0])
  assert.throws(() => resolveScenario('nope', 0), /Unknown scenario "nope"/)
})

test('server switches scenarios at runtime and busts the cache', async () => {
  await withServer({ cacheMs: 60_000 }, async base => {
    const get = async () => (await (await fetch(`${base}/v1/summary`)).json()) as { scenario: string; totals: { nodesOnline: number } }
    assert.equal((await get()).scenario, 'homelab')

    const list = await (await fetch(`${base}/mock/scenario`)).json()
    assert.equal(list.current, 'homelab')
    assert.ok('node-down' in list.scenarios && 'cycle' in list.scenarios)

    assert.equal((await fetch(`${base}/mock/scenario/node-down`, { method: 'PUT' })).status, 200)
    const s = await get()
    assert.equal(s.scenario, 'node-down')
    assert.equal(s.totals.nodesOnline, 2)

    const bad = await fetch(`${base}/mock/scenario/nope`, { method: 'PUT' })
    assert.equal(bad.status, 400)

    await fetch(`${base}/mock/scenario/unreachable`, { method: 'PUT' })
    const down = await fetch(`${base}/v1/summary`)
    assert.equal(down.status, 502)
    assert.match((await down.json()).message, /ETIMEDOUT/)
  })
})

test('mock control routes do not exist outside mock mode', async () => {
  const cfg: RelayConfig = { host: '127.0.0.1', port: 0, mock: false, mockScenario: 'homelab', mockCycleSec: 30, allowedOrigins: ['*'], cacheMs: 0 }
  const server = createServer(cfg, async () => summarize([]))
  await new Promise<void>(r => server.listen(0, '127.0.0.1', r))
  const { port } = server.address() as AddressInfo
  try {
    assert.equal((await fetch(`http://127.0.0.1:${port}/mock/scenario/healthy`, { method: 'PUT' })).status, 404)
  } finally {
    server.close()
  }
})

test('summary lists recent tasks newest first with a simple state, and guest disk/net', () => {
  const s = run('homelab')
  assert.deepEqual(s.tasks.map(t => `${t.type} ${t.id} ${t.state}`), ['vzdump 202 running', 'vzdump 201 failed', 'vzdump 101 ok'])
  assert.equal(s.tasks[1].message, 'job errors')
  const jf = s.nodes[0].guests.find(g => g.vmid === 101)!
  assert.ok(jf.disk > 0 && jf.maxdisk > jf.disk && jf.netin > 0)
})

test('failed tasks read as plain language', async () => {
  const { taskFailure } = await import('../src/summarize.ts')
  const names = new Map([['101', 'dev']])
  assert.equal(taskFailure({ type: 'aptupdate', node: 'pve' }, names), 'Package update failed on pve')
  assert.equal(taskFailure({ type: 'qmstart', id: '101', node: 'pve' }, names), 'Start failed: 101 dev')
  assert.equal(taskFailure({ type: 'vzdump', id: '999', node: 'pve' }, names), 'Backup failed: 999')
  assert.equal(taskFailure({ type: 'download', id: 'debian.iso', node: 'pve' }, names), 'Download failed on pve')
  assert.equal(taskFailure({ type: 'somethingnew', node: 'pve' }, names), 'somethingnew failed on pve')
})
