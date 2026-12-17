import { test } from 'node:test'
import assert from 'node:assert/strict'
import { summarize } from '../../relay/src/summarize.ts'
import { SCENARIOS } from '../../relay/src/mock.ts'
import type { Summary } from '../../relay/src/types.ts'
import type { Change } from '../src/changes.ts'
import {
  HEADER_INNER_W, HOME, LIST_ROWS, MAX_COLUMNS, SCREEN, SPACE_PX, TEXT_ROWS,
  bar, cellRegion, cellText, composeLine, duration, listPages, renderScreen, rowView, size, textWidth, wrap,
  type Route, type Screen, type ScreenState,
} from '../src/render.ts'

const now = new Date('2026-11-26T20:41:00')
const build = (name: string): Summary => {
  const { resources, tasks } = SCENARIOS[name].build(now.getTime())
  return summarize(resources, tasks, { now, source: 'mock' })
}
const s = build('homelab')
const st = (route: Route, extra: Partial<ScreenState> = {}): ScreenState => ({ summary: s, route, now, changes: [], unseen: 0, ...extra })
const screen = (route: Route, extra: Partial<ScreenState> = {}) => renderScreen(st(route, extra))

// Every screen reachable from Home by following list rows.
function walk(state: ScreenState): Screen[] {
  const seen = new Set<string>()
  const out: Screen[] = []
  const visit = (route: Route) => {
    const key = JSON.stringify(route)
    if (seen.has(key)) return
    seen.add(key)
    const sc = renderScreen({ ...state, route })
    out.push(sc)
    for (const r of sc.list?.rows ?? []) visit(r.go)
  }
  visit(HOME)
  return out
}

const manyChanges: Change[] = Array.from({ length: 20 }, (_, i) => ({ at: now.getTime() - i * 60_000, level: 'warn', text: `guest-${i} stopped` }))

test('home lists Alerts, Changes and each node, with a status cell per row', () => {
  const home = screen(HOME)
  assert.equal(home.back, undefined) // double-tap exits
  assert.equal(home.headerLeft, '3/3 nodes   8/9 guests up')
  assert.deepEqual(home.list!.rows.map(r => r.label), ['Alerts', 'Changes', 'pve1', 'pve2', 'pve3'])
  assert.deepEqual(home.list!.rows[0].cell, { kind: 'text', text: 'local-zfs on pve1 91%   +1 more', tone: 'normal' })
  assert.deepEqual(home.list!.rows[1].cell, { kind: 'text', text: 'none yet', tone: 'dim' })
  const pve1 = home.list!.rows[2].cell
  assert.equal(pve1.kind, 'meters')
  assert.match(cellText(pve1), /^cpu \d+%  mem \d+%  3\/4$/)
  assert.equal(home.headerRight, '2 alerts  20:41')
})

test('node -> guest -> back to the right node page', () => {
  const node = screen({ kind: 'node', name: 'pve2', page: 0 })
  assert.deepEqual(node.back, HOME)
  assert.deepEqual(node.list!.rows.map(r => r.label), ['+ 200 adguard', '+ 201 home-assistant', '* 202 k3s-node1'])
  assert.match(cellText(node.list!.rows[2].cell), /^vm  \d+%  5\.2G  backup$/)
  assert.equal(cellText(screen({ kind: 'node', name: 'pve1', page: 0 }).list!.rows[3].cell), 'vm  stopped')

  const guest = screen(node.list!.rows[2].go)
  assert.equal(guest.headerLeft, 'k3s-node1   vm 202 on pve2')
  assert.deepEqual(guest.back, { kind: 'node', name: 'pve2', page: 0 })
  const [labels, values] = guest.columns!
  assert.deepEqual(labels.lines, ['Status', 'CPU', 'Memory', 'Disk', 'Network', 'Backup', 'Lock'])
  assert.equal(values.lines[5], 'running, started 4m ago')
  assert.equal(values.lines[6], 'backup')
})

test('guest detail: stopped guest, VM without guest agent, failed backup', () => {
  const win = screen({ kind: 'guest', vmid: 103 }).columns![1].lines
  assert.deepEqual(win.slice(0, 5), ['stopped', '4 cores', '8.0G', '19G of 32G (60%)', '-'])
  const nas = screen({ kind: 'guest', vmid: 100 }).columns![1].lines // even VM ids have no guest agent in the mock
  assert.equal(nas[3], '64G (no guest agent)')
  const ha = screen({ kind: 'guest', vmid: 201 }).columns![1].lines
  assert.equal(ha[5], 'failed, 3h ago')
  assert.equal(screen({ kind: 'guest', vmid: 999 }).columns![0].lines[0], 'This guest is no longer reported.')
})

test('long guest lists page with Prev/Next rows, never more than LIST_ROWS', () => {
  const big = build('big')
  const pages = listPages(big.nodes[0].guests)
  assert.deepEqual(pages.map(p => p.length), [5, 4, 4, 4, 4, 3])
  const p0 = renderScreen(st({ kind: 'node', name: 'pve1', page: 0 }, { summary: big }))
  assert.equal(p0.list!.rows.at(-1)!.label, 'Next >')
  assert.equal(p0.headerRight, '20:41  1/6')
  const paged = renderScreen(st({ kind: 'node', name: 'pve1', page: 0 }, { summary: { ...big, alerts: s.alerts } }))
  assert.equal(paged.headerRight, '!2  20:41  1/6') // short alert count when there's a pager
  const p1 = renderScreen(st(p0.list!.rows.at(-1)!.go, { summary: big }))
  assert.equal(p1.list!.rows[0].label, '< Prev')
  assert.deepEqual(p1.list!.rows[0].go, { kind: 'node', name: 'pve1', page: 0 })
  // A guest on page 3 goes back to page 3.
  const g = renderScreen(st(renderScreen(st({ kind: 'node', name: 'pve1', page: 3 }, { summary: big })).list!.rows[1].go, { summary: big }))
  assert.deepEqual(g.back, { kind: 'node', name: 'pve1', page: 3 })
})

test('alerts and changes pages; Home shows unseen changes', () => {
  const alerts = screen({ kind: 'alerts', page: 0 })
  assert.deepEqual(alerts.columns![0].lines, ['! local-zfs on pve1 91%', '! Backup failed: 201 home-assistant'])

  assert.deepEqual(screen(HOME, { changes: manyChanges, unseen: 3 }).list!.rows[1].cell, { kind: 'text', text: 'guest-0 stopped   +2 new', tone: 'bright' })
  const old = [{ ...manyChanges[0], at: now.getTime() - 5 * 60_000 }]
  assert.equal(cellText(screen(HOME, { changes: old }).list!.rows[1].cell), 'guest-0 stopped, 5m ago')
  assert.equal(cellText(screen(HOME, { changes: [{ ...old[0], away: true }] }).list!.rows[1].cell), 'guest-0 stopped, while away')

  const ch = screen({ kind: 'changes', page: 2 }, { changes: manyChanges })
  assert.match(ch.headerRight, / 3\/3$/)
  assert.deepEqual(ch.columns![0].lines, ['20:25', '20:24', '20:23', '20:22'])
  assert.equal(ch.columns![1].lines[0], '! guest-16 stopped')
})

test('screen structure is stable across refreshes, so text updates in place', () => {
  const later = build('homelab')
  const b = renderScreen(st(HOME, { summary: { ...later, fetchedAt: new Date(now.getTime() + 60_000).toISOString() } }))
  assert.equal(screen(HOME).structure, b.structure)
  const node = { kind: 'node', name: 'pve1', page: 0 } as const
  assert.equal(screen(node).structure, renderScreen(st(node, { summary: later })).structure)
})

test('long names are clipped in the header', () => {
  const big = build('big')
  const g = renderScreen(st({ kind: 'guest', vmid: 1100 }, { summary: big }))
  assert.equal(g.headerLeft, 'postgres-primary-database   vm 1100 on pve1') // fits at real glyph widths
  const long = renderScreen(st({ kind: 'node', name: 'pve1', page: 0 }, { summary: { ...big, nodes: big.nodes.map(n => ({ ...n, name: n.name === 'pve1' ? 'pve1-with-a-really-long-hostname.example' : n.name })) } }))
  assert.ok(long.route.kind === 'node')
  const lg = renderScreen(st({ kind: 'guest', vmid: 1100 }, { summary: { ...big, nodes: big.nodes.map(n => ({ ...n, guests: n.guests.map(g => g.vmid === 1100 ? { ...g, name: 'a-very-long-guest-name-that-will-not-fit-anywhere' } : g) })) } }))
  assert.match(lg.headerLeft, /\.\.\.$/)
  assert.ok(textWidth(lg.header) <= HEADER_INNER_W)
  assert.ok(textWidth(g.header) <= HEADER_INNER_W)
  assert.ok(g.header.endsWith('20:41'))
})

test('node rows fit and keep clear of the bars at every CPU and memory value', () => {
  const w = cellRegion(screen(HOME)).w
  for (const count of ['3/4', '21/24', '100/120']) {
    for (let cpu = 0; cpu <= 100; cpu++) {
      for (let mem = 0; mem <= 100; mem++) {
        const v = rowView({ kind: 'meters', cpu: cpu / 100, mem: mem / 100, count }, w)
        assert.ok(textWidth(v.line) <= w - 4, `row too wide: "${v.line}"`)
        for (const b of v.bars) for (const seg of v.segs) {
          const sw = textWidth(seg.text)
          const x = seg.align === 'right' ? seg.x - sw : seg.x
          assert.ok(!(x < b.x + b.w + 4 && x + sw + 4 > b.x), `bar under "${seg.text}"`)
        }
      }
    }
  }
})

test('every reachable screen in every scenario fits the display', () => {
  const states: ScreenState[] = []
  for (const name of Object.keys(SCENARIOS)) {
    try {
      states.push(st(HOME, { summary: build(name), changes: manyChanges, unseen: 5 }))
    } catch { /* unreachable / flaky: covered below */ }
  }
  const screens = states.flatMap(walk)
  screens.push(renderScreen({ route: HOME, now, changes: [], unseen: 0, error: 'Relay returned HTTP 502: connect ETIMEDOUT 192.168.1.10:8006' }))
  screens.push(...[0, 1, 2].map(page => screen({ kind: 'changes', page }, { changes: manyChanges })))
  assert.ok(screens.length > 60, `walked only ${screens.length} screens`)

  const ascii = (t: string, where: string) => assert.match(t, /^[\x20-\x7e]*$/, `non-ASCII in ${where}: "${t}"`)
  for (const sc of screens) {
    const where = JSON.stringify(sc.route)
    ascii(sc.headerLeft, where)
    ascii(sc.headerRight, where)
    ascii(sc.header, where)
    assert.ok(textWidth(sc.header) <= HEADER_INNER_W, `header too wide in ${where}: ${sc.header}`)
    if (sc.list) {
      assert.ok(sc.list.rows.length <= LIST_ROWS, `${where}: ${sc.list.rows.length} rows`)
      const region = cellRegion(sc)
      for (const r of sc.list.rows) {
        ascii(r.label, where)
        assert.ok(r.label.length <= 64, 'firmware item limit')
        assert.ok(textWidth(r.label) <= sc.list.width - 24, `${where} label too wide: "${r.label}"`)
        const v = rowView(r.cell, region.w)
        ascii(v.line, where)
        assert.ok(textWidth(v.line) <= region.w - 4, `${where} row too wide: "${v.line}"`)
        // No bar may sit under text on its row.
        for (const b of v.bars) {
          for (const seg of v.segs) {
            const w = textWidth(seg.text)
            const start = seg.align === 'right' ? seg.x - w : seg.x
            const overlap = start < b.x + b.w + 4 && start + w + 4 > b.x
            assert.ok(!overlap, `${where} bar ${b.x}-${b.x + b.w} under "${seg.text}" at ${start}-${start + w}`)
          }
        }
      }
    } else {
      const cols = sc.columns!
      assert.ok(cols.length <= MAX_COLUMNS)
      cols.forEach((c, i) => {
        assert.ok(c.lines.length <= TEXT_ROWS, `${where}: ${c.lines.length} lines`)
        c.lines.forEach((line, r) => {
          ascii(line, where)
          const next = cols[i + 1]
          const limit = next?.lines[r] ? next.x - c.x - 8 : SCREEN.width - c.x - 8
          assert.ok(textWidth(line) <= limit, `${where} col${i} too wide: "${line}"`)
        })
      })
    }
  }
})

test('helpers', () => {
  assert.equal(bar(0.5), '[###--]')
  assert.equal(bar(2), '[#####]')
  assert.equal(duration(42.7), '42s')
  assert.equal(duration(90), '1m')
  assert.equal(duration(3 * 86400), '3d')
  assert.equal(size(102 * 1024 ** 2), '102M')
  assert.equal(size(1.94 * 1024 ** 3), '1.9G')
  assert.deepEqual(wrap('a b c', textWidth('a b') + 1), ['a b', 'c'])
})

test('composeLine places text at pixel stops within half a space', () => {
  const line = composeLine([{ text: 'cpu', x: 0 }, { text: '27%', x: 166, align: 'right' }, { text: '3/4', x: 406, align: 'right' }])
  const end27 = textWidth(line.slice(0, line.indexOf('27%') + 3))
  // Right-aligned text lands at most one space short of its stop, never past it.
  assert.ok(end27 <= 166 && end27 > 166 - SPACE_PX - 1, `27% ends at ${end27}`)
  assert.ok(textWidth(line) <= 406 && textWidth(line) > 406 - SPACE_PX - 1, `line ends at ${textWidth(line)}`)
  // Colliding segments still get one space between them.
  assert.equal(composeLine([{ text: 'abc', x: 0 }, { text: 'd', x: 2 }]), 'abc d')
  assert.deepEqual(listPages([1, 2, 3, 4, 5, 6]), [[1, 2, 3, 4, 5, 6]])
  assert.deepEqual(listPages([1, 2, 3, 4, 5, 6, 7]), [[1, 2, 3, 4, 5], [6, 7]])
  assert.deepEqual(listPages([]), [[]])
})

test('before setup, the glasses say what to do instead of showing an error', () => {
  const sc = renderScreen({ route: HOME, now, changes: [], unseen: 0, setup: true, error: 'No relay URL set.' })
  const text = sc.columns!.flatMap(c => c.lines).join(' ')
  assert.match(text, /Welcome to Rackglance/)
  assert.doesNotMatch(text, /reach the relay/)
  assert.match(text, /Tap to try a demo/)
  assert.ok(sc.columns!.every(c => c.lines.length <= TEXT_ROWS))
  for (const c of sc.columns!) for (const line of c.lines) assert.ok(textWidth(line) <= SCREEN.width - 32, line)
})
