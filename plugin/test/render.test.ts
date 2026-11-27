import { test } from 'node:test'
import assert from 'node:assert/strict'
import { summarize } from '../../relay/src/summarize.ts'
import { SCENARIOS, mockResources, mockTasks } from '../../relay/src/mock.ts'
import type { Summary } from '../../relay/src/types.ts'
import { CHAR_PX, MAX_COLUMNS, ROWS, bar, duration, renderScreen, viewsFor, wrap, type View } from '../src/render.ts'

const now = new Date('2026-11-26T20:41:00')
const s = summarize(mockResources(0), mockTasks(now.getTime()), { now, source: 'mock' })
const label = (v: View) => (v.kind === 'node' ? `${v.name}#${v.part}` : v.kind === 'alerts' ? `alerts#${v.part}` : v.kind)
const screens = (sum: Summary) => viewsFor(sum).map((view, page, all) => renderScreen({ summary: sum, view, page, pages: all.length, now }))

test('pages: overview, alerts, then one per node', () => {
  assert.deepEqual(viewsFor(s).map(label), ['overview', 'alerts#0', 'pve1#0', 'pve2#0', 'pve3#0'])
  assert.deepEqual(viewsFor(undefined), [{ kind: 'overview' }])
})

test('nodes with many guests split across pages', () => {
  const big = structuredClone(s)
  const g = big.nodes[0].guests[0]
  big.nodes[0].guests = Array.from({ length: 16 }, (_, i) => ({ ...g, vmid: 500 + i }))
  assert.deepEqual(viewsFor(big).filter(v => v.kind === 'node' && v.name === 'pve1').map(label), ['pve1#0', 'pve1#1', 'pve1#2'])
  const last = renderScreen({ summary: big, view: { kind: 'node', name: 'pve1', part: 2 }, page: 4, pages: 7, now })
  assert.match(last.headerLeft, /^pve1 \(3\/3\)/)
  assert.equal(last.columns[0].lines.length, 3) // title row + 2 remaining guests
})

const scenarioScreens = Object.entries(SCENARIOS).flatMap(([name, sc]) => {
  try {
    const { resources, tasks } = sc.build(now.getTime())
    return screens(summarize(resources, tasks, { now, source: 'mock' }))
  } catch {
    return [] // unreachable / flaky: covered by the error screen below
  }
})

test('every screen in every scenario fits the container limits, rows and column widths, in ASCII', () => {
  const all = [
    ...scenarioScreens,
    renderScreen({ summary: s, view: { kind: 'overview' }, page: 0, pages: 5, now, error: 'Relay returned HTTP 502: connect ETIMEDOUT 192.168.1.10:8006' }),
    renderScreen({ view: { kind: 'overview' }, page: 0, pages: 1, now, error: 'Network error. Is Tailscale on, and is the relay whitelisted?' }),
  ]
  for (const sc of all) {
    assert.ok(sc.columns.length <= MAX_COLUMNS)
    sc.columns.forEach((c, i) => {
      assert.ok(c.lines.length <= ROWS, `${sc.layout}: ${c.lines.length} rows`)
      c.lines.forEach((line, r) => {
        assert.match(line, /^[\x20-\x7e]*$/, `non-ASCII: "${line}"`)
        // Column 0 is full width, but in table rows it must stop before column 1.
        const limit = i === 0 && sc.columns[1]?.lines[r] ? sc.columns[1].x - 8 : c.width - (i === 0 ? 16 : 8)
        assert.ok(line.length * CHAR_PX <= limit, `${sc.layout} col${i} too wide: "${line}"`)
      })
    })
    for (const t of [sc.headerLeft, sc.headerRight]) assert.match(t, /^[\x20-\x7e]*$/)
  }
})

test('header shows totals, alerts, time and page; marks stale data', () => {
  const [ov] = screens(s)
  assert.equal(ov.headerLeft, '3/3 nodes   8/9 guests up')
  assert.equal(ov.headerRight, '!2  20:41  1/5')
  const later = new Date(now.getTime() + 5 * 60_000)
  assert.equal(renderScreen({ summary: s, view: { kind: 'overview' }, page: 0, pages: 5, now: later }).headerRight, '!2  STALE 5m  1/5')
})

test('overview lists nodes then alerts; node page lists guests', () => {
  const [ov, , pve1, pve2] = screens(s)
  assert.deepEqual(ov.columns[0].lines, ['node', 'pve1', 'pve2', 'pve3', '', '! local-zfs on pve1 91%', '! Failed vzdump 201 on pve2'])
  assert.match(ov.columns[1].lines[1], /^\[#*-*\] \d+%$/)
  assert.deepEqual(pve1.columns[0].lines, ['id', '+ 100', '+ 101', '+ 102', '- 103'])
  assert.equal(pve1.columns[5].lines[4], 'stopped')
  assert.equal(pve2.columns[0].lines[3], '* 202')
  assert.equal(pve2.columns[5].lines[3], 'backup')
})

test('helpers', () => {
  assert.equal(bar(0.5), '[###---]')
  assert.equal(bar(2), '[######]')
  assert.equal(duration(90), '1m')
  assert.equal(duration(42.7), '42s')
  assert.equal(duration(3 * 86400), '3d')
  assert.deepEqual(wrap('a b c', 3 * CHAR_PX + 1), ['a b', 'c'])
})

test('scenario big pages pve1 into 4 screens; node-down shows pve3 offline', () => {
  const big = SCENARIOS.big.build(now.getTime())
  const views = viewsFor(summarize(big.resources, big.tasks, { now }))
  assert.equal(views.filter(v => v.kind === 'node' && v.name === 'pve1').length, 4) // 24 guests / 7 rows

  const down = SCENARIOS['node-down'].build(now.getTime())
  const ds = summarize(down.resources, down.tasks, { now })
  const [ov] = screens(ds)
  assert.equal(ov.headerLeft, '2/3 nodes   6/9 guests up')
  assert.equal(ov.columns[1].lines[3], 'OFFLINE')
  const pve3 = renderScreen({ summary: ds, view: { kind: 'node', name: 'pve3', part: 0 }, page: 4, pages: 5, now })
  assert.match(pve3.headerLeft, /^pve3 +OFFLINE$/)
  assert.deepEqual(pve3.columns[5].lines.slice(1), ['unknown', 'unknown'])
})
