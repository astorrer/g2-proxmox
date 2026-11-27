import { test } from 'node:test'
import assert from 'node:assert/strict'
import { summarize } from '../../relay/src/summarize.ts'
import { SCENARIOS } from '../../relay/src/mock.ts'
import { MAX_CHANGES, diff, record, snapshot, type Snapshot } from '../src/changes.ts'

const T = Date.parse('2026-11-26T20:00:00Z')
const snap = (name: string, at = T): Snapshot => {
  const { resources, tasks } = SCENARIOS[name].build(at)
  return snapshot(summarize(resources, tasks, { now: new Date(at) }))
}
const texts = (a: string, b: string) => diff(snap(a), snap(b, T + 15_000)).map(c => `${c.level}: ${c.text}`)

test('no changes between two healthy polls', () => {
  assert.deepEqual(texts('healthy', 'healthy'), [])
})

test('node going down reports the node only, not each guest or its alert', () => {
  assert.deepEqual(texts('healthy', 'node-down'), ['crit: pve3 went offline'])
  assert.deepEqual(texts('node-down', 'healthy'), ['info: pve3 back online'])
})

test('guest crash: stopped, HA error and failed start alerts', () => {
  assert.deepEqual(texts('healthy', 'guest-crash'), [
    'warn: jellyfin stopped',
    'warn: Alert: HA error: 100 truenas',
    'warn: Alert: Failed vzstart 101 on pve1',
  ])
  assert.deepEqual(texts('guest-crash', 'healthy'), [
    'info: jellyfin started',
    'info: Cleared: HA error: 100 truenas',
    'info: Cleared: Failed vzstart 101 on pve1',
  ])
})

test('backup locks start and finish', () => {
  assert.deepEqual(texts('healthy', 'backup-running'), [
    'info: truenas: backup started',
    'info: immich: backup started',
    'info: home-assistant: snapshot started',
  ])
})

test('restart detected when uptime goes backwards; guests added and removed', () => {
  const a = snap('healthy')
  const b: Snapshot = structuredClone(a)
  b.at += 15_000
  b.guests['101'].uptime = 12
  b.guests['777'] = { name: 'newbie', node: 'pve2', kind: 'ct', status: 'running', uptime: 5 }
  delete b.guests['300']
  assert.deepEqual(diff(a, b).map(c => c.text), ['jellyfin restarted', 'New ct 777 newbie on pve2', 'ct 300 tailscale-exit removed'])
})

test('repeat counts on alerts do not register as a change', () => {
  const a = snap('guest-crash')
  const b = structuredClone(a)
  assert.ok(a.alerts.includes('Failed vzstart 101 on pve1')) // "(x2)" stripped
  assert.deepEqual(diff(a, b), [])
})

test('record puts newest first, marks away changes and caps the log', () => {
  let log = record([], [{ level: 'info', text: 'a' }, { level: 'info', text: 'b' }], 1)
  assert.deepEqual(log.map(c => c.text), ['b', 'a'])
  log = record(log, [{ level: 'warn', text: 'c' }], 2, true)
  assert.deepEqual(log[0], { level: 'warn', text: 'c', at: 2, away: true })
  for (let i = 0; i < 60; i++) log = record(log, [{ level: 'info', text: `x${i}` }], 3 + i)
  assert.equal(log.length, MAX_CHANGES)
  assert.equal(log[0].text, 'x59')
})
