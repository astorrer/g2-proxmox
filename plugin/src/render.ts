// Pure screen layout for the 576x288 glasses display.
// No SDK imports here, so this runs in tests and in the phone-side preview.
//
// Navigation is a drill-down: Home -> node -> guest, plus Alerts and Changes.
// List pages use the firmware's native list (swipe moves the highlight, tap
// opens), with a status line beside each row.
//
// All text uses the firmware font. @evenrealities/pretext has its exact
// glyph widths, so a row's values are placed at pixel "stops" by padding
// with spaces (5px each, so within about 2px). Bars are the only graphics:
// they're drawn as images at the same stops (see draw.ts).
//
// Measured in the simulator (SDK 0.0.16):
//   - list rows are 40px apart; moving the highlight sends no events, only a
//     tap does, so cells can't follow the highlight. Lists are kept to
//     LIST_ROWS rows so they never scroll natively and cells stay aligned.

import { getTextWidth, pxTruncate } from '@evenrealities/pretext'
import type { Alert, GuestSummary, NodeSummary, Summary, TaskSummary } from '../../relay/src/types.ts'
import type { Change } from './changes.ts'

export const SCREEN = { width: 576, height: 288 }
export const HEADER_H = 40
export const BODY_Y = 44
export const TEXT_ROWS = 8 // text lines that fit the body
export const LIST_ROWS = 6 // list rows that fit the body without scrolling
export const LIST_ROW_H = 40
export const LINE_H = 27 // firmware line height
export const SPACE_PX = getTextWidth(' ')
export const MAX_COLUMNS = 6 // 8 text containers max: header + rule + 6 body
export const MARGIN = 16 // left/right breathing room; the panel edges are hard to read
export const LIST_X = 8
// Header container minus its padding, less a little slack: a line that
// reaches the exact edge wraps and shows a scrollbar.
export const HEADER_INNER_W = SCREEN.width - 2 * MARGIN - 12 - 10
export const HOME_LIST_W = 140
export const NODE_LIST_W = 240

export type Route =
  | { kind: 'home'; page: number }
  | { kind: 'node'; name: string; page: number }
  | { kind: 'guest'; vmid: number }
  | { kind: 'alerts'; page: number }
  | { kind: 'changes'; page: number }

export const HOME: Route = { kind: 'home', page: 0 }

export type Tone = 'dim' | 'normal' | 'bright'

// What's drawn beside a list row. Cells are rendered to images (real bars,
// right-aligned numbers), so they're data here, not text.
export type Cell =
  | { kind: 'text'; text: string; tone?: Tone }
  | { kind: 'meters'; cpu: number; mem: number; count: string } // a node
  | { kind: 'guest'; type: string; running: boolean; cpu: number; mem: string; note?: string }

export interface Row {
  label: string // drawn by the native list
  cell: Cell
  go: Route
}

export interface Column {
  x: number
  width: number
  lines: string[]
  tone?: Tone
}

// A piece of text placed at a pixel position within a line.
export interface Seg { text: string; x: number; align?: 'right' }
// A meter drawn as an image, in the same coordinates as the line's segments.
export interface Bar { x: number; w: number; f: number }
// How one list row's status line looks.
export interface RowView { segs: Seg[]; line: string; tone: Tone; bars: Bar[] }

export interface Screen {
  route: Route
  back?: Route // double-tap target; undefined means "exit the app"
  header: string // one firmware line: left part, then the right part right-aligned
  headerLeft: string
  headerRight: string
  list?: { width: number; rows: Row[] }
  columns?: Column[]
  // Same structure => same containers => text can be updated in place.
  // A change (e.g. a list label) needs a page rebuild, which also resets the
  // list highlight, so labels avoid fast-changing values.
  structure: string
}

export interface ScreenState {
  summary?: Summary
  route: Route
  now: Date
  error?: string
  setup?: boolean // no relay URL or token entered yet
  demo?: boolean // showing sample data
  changes: Change[]
  unseen: number // changes newer than the last visit to the Changes page
}

// ---------- formatting helpers ----------

const GiB = 1024 ** 3
const pct = (f: number) => `${Math.round(f * 100)}%`
const ratio = (used: number, max: number) => (max > 0 ? used / max : 0)
export const textWidth = (s: string) => getTextWidth(s)

export function size(b: number): string {
  if (b >= 10 * GiB) return `${Math.round(b / GiB)}G`
  if (b >= GiB) return `${(b / GiB).toFixed(1)}G`
  if (b >= 1024 ** 2) return `${Math.round(b / 1024 ** 2)}M`
  return `${Math.round(b / 1024)}K`
}

export function clip(s: string, px: number): string {
  return pxTruncate(s, px)
}

// Lays segments out on one line by padding with spaces. Right-aligned
// segments end at x. Overlapping segments keep at least one space between.
export function composeLine(segs: Seg[]): string {
  let out = ''
  let cursor = 0
  for (const seg of segs) {
    if (!seg.text) continue
    const w = getTextWidth(seg.text)
    const start = seg.align === 'right' ? seg.x - w : seg.x
    const min = out ? 1 : 0
    // Right-aligned text must never overshoot its stop, so round down.
    const gap = (start - cursor) / SPACE_PX
    let spaces = Math.max(min, seg.align === 'right' ? Math.floor(gap) : Math.round(gap))
    // Measure in context (kerning, per-glyph rounding) and pull back if a
    // right-aligned segment still overshoots its stop.
    while (seg.align === 'right' && spaces > min && getTextWidth(out + ' '.repeat(spaces) + seg.text) > seg.x) spaces--
    out += ' '.repeat(spaces) + seg.text
    cursor = getTextWidth(out)
  }
  return out
}

export function bar(f: number, width = 5): string {
  const filled = Math.round(Math.min(1, Math.max(0, f)) * width)
  return '[' + '#'.repeat(filled) + '-'.repeat(width - filled) + ']'
}

export function duration(sec: number): string {
  if (sec <= 0) return '-'
  if (sec < 60) return `${Math.floor(sec)}s`
  if (sec < 3600) return `${Math.floor(sec / 60)}m`
  if (sec < 86400) return `${Math.floor(sec / 3600)}h`
  return `${Math.floor(sec / 86400)}d`
}

export function clock(d: Date): string {
  return `${String(d.getHours()).padStart(2, '0')}:${String(d.getMinutes()).padStart(2, '0')}`
}

export function wrap(text: string, px = SCREEN.width - 2 * MARGIN): string[] {
  const out: string[] = []
  let line = ''
  for (const word of text.split(/\s+/).filter(Boolean)) {
    if (line && getTextWidth(`${line} ${word}`) > px) {
      out.push(line)
      line = word
    } else {
      line = line ? `${line} ${word}` : word
    }
  }
  if (line) out.push(line)
  return out.map(l => clip(l, px))
}

function chunk<T>(xs: T[], n: number): T[][] {
  const out: T[][] = []
  for (let i = 0; i < xs.length; i += n) out.push(xs.slice(i, i + n))
  return out.length ? out : [[]]
}

// Splits list items into pages of at most LIST_ROWS rows, counting the
// "< Prev" / "Next >" rows that paging needs.
export function listPages<T>(items: T[], rows = LIST_ROWS): T[][] {
  const pages: T[][] = []
  let i = 0
  while (i < items.length || pages.length === 0) {
    const cap = rows - (pages.length ? 1 : 0)
    const rest = items.length - i
    const take = rest <= cap ? rest : cap - 1
    pages.push(items.slice(i, i + take))
    i += take
    if (rest <= cap) break
  }
  return pages
}

function paged<T>(items: T[], page: number, route: (page: number) => Route, toRow: (item: T) => Row) {
  const pages = listPages(items)
  const p = Math.min(Math.max(0, page), pages.length - 1)
  const rows: Row[] = []
  if (p > 0) rows.push({ label: '< Prev', cell: { kind: 'text', text: `page ${p} of ${pages.length}`, tone: 'dim' }, go: route(p - 1) })
  rows.push(...pages[p].map(toRow))
  if (p < pages.length - 1) rows.push({ label: 'Next >', cell: { kind: 'text', text: `page ${p + 2} of ${pages.length}`, tone: 'dim' }, go: route(p + 1) })
  return { rows, page: p, pages: pages.length }
}

// ---------- shared pieces ----------

const alertLine = (a: Alert) => `${a.level === 'crit' ? '!!' : '!'} ${a.text}`
const alertLines = (alerts: Alert[]) => alerts.flatMap(a => wrap(alertLine(a)))
const markOf = (g: GuestSummary) => (g.lock ? '*' : g.status === 'running' ? '+' : g.status === 'paused' ? '~' : '-')

function headerRight(st: ScreenState, page?: { page: number; pages: number }): string {
  const parts: string[] = []
  const s = st.summary
  const n = s?.alerts.length ?? 0
  if (n) parts.push(page && page.pages > 1 ? `!${n}` : `${n} alert${n > 1 ? 's' : ''}`)
  if (s) {
    const age = (st.now.getTime() - Date.parse(s.fetchedAt)) / 1000
    parts.push(st.error || age > 90 ? `STALE ${duration(age)}` : clock(new Date(s.fetchedAt)))
  }
  if (page && page.pages > 1) parts.push(`${page.page + 1}/${page.pages}`)
  return parts.join('  ')
}

const BODY_W = SCREEN.width - 2 * MARGIN

// Columns at offsets relative to the left margin. Column 0 spans the full
// width (it captures input), so rows with a single cell can run full width.
function textColumns(xs: number[], rows: string[][], tones: Tone[] = []): Column[] {
  return xs.map((x, i) => {
    const cell = (xs[i + 1] ?? BODY_W) - x - 8
    return {
      x: MARGIN + x,
      width: i === 0 ? SCREEN.width - MARGIN : cell + 8,
      tone: tones[i],
      lines: rows.map(r => {
        if (!r[i]) return ''
        const spans = i === 0 && r.length === 1
        return clip(r[i], spans ? BODY_W : cell)
      }),
    }
  })
}

const fullText = (lines: string[], tone?: Tone): Column[] => [{ x: MARGIN, width: SCREEN.width - MARGIN, lines: lines.map(l => clip(l, BODY_W)), tone }]

export function cellText(c: Cell): string {
  if (c.kind === 'text') return c.text
  if (c.kind === 'meters') return `cpu ${pct(c.cpu)}  mem ${pct(c.mem)}  ${c.count}`
  return c.running ? `${c.type}  ${pct(c.cpu)}  ${c.mem}${c.note ? '  ' + c.note : ''}` : `${c.type}  ${c.note ?? ''}`.trimEnd()
}

const HOT = 0.9 // meters at or above this are shown bright

// Turns a cell into one firmware text line plus the bars drawn beside it.
// x positions are relative to the start of the cell region.
export function rowView(c: Cell, width: number): RowView {
  let segs: Seg[]
  let bars: Bar[] = []
  let tone: Tone = 'normal'
  if (c.kind === 'text') {
    segs = [{ text: clip(c.text, width - 4), x: 0 }]
    tone = c.tone ?? 'normal'
  } else if (c.kind === 'meters') {
    // cpu [bar] 34%    mem [bar] 66%      3/4
    const BAR = 56
    const LABEL = 48 // room for "cpu"/"mem" before the bar
    const PCT = 50 // room for "100%" after the bar
    const block = 170 // leaves room for a count like 100/120
    segs = []
    for (const [i, label, f] of [[0, 'cpu', c.cpu], [1, 'mem', c.mem]] as const) {
      const x = i * block
      // Right-aligned so the % sign lines up; "100%" still clears the bar.
      segs.push({ text: label, x }, { text: pct(f), x: x + LABEL + BAR + PCT, align: 'right' })
      bars.push({ x: x + LABEL, w: BAR, f })
    }
    segs.push({ text: c.count, x: width - 4, align: 'right' })
    if (c.cpu >= HOT || c.mem >= HOT) tone = 'bright'
  } else if (!c.running) {
    segs = [{ text: c.type, x: 0 }, { text: clip(c.note ?? 'stopped', width - 40), x: 34 }]
    tone = 'dim'
  } else {
    // vm [bar] 12%   16G   backup
    segs = [
      { text: c.type, x: 0 },
      { text: pct(c.cpu), x: 140, align: 'right' },
      { text: c.mem, x: 210, align: 'right' },
      ...(c.note ? [{ text: clip(c.note, width - 226), x: 222 }] : []),
    ]
    bars = [{ x: 32, w: 60, f: c.cpu }]
    if (c.cpu >= HOT) tone = 'bright'
  }
  return { segs, line: composeLine(segs), tone, bars }
}

function header(left: string, right: string): { header: string; headerLeft: string; headerRight: string } {
  const room = HEADER_INNER_W - (right ? getTextWidth(right) + 24 : 0)
  const l = clip(left, room)
  return { header: composeLine([{ text: l, x: 0 }, { text: right, x: HEADER_INNER_W, align: 'right' }]), headerLeft: l, headerRight: right }
}

function textScreen(st: ScreenState, back: Route | undefined, headerLeft: string, columns: Column[], page?: { page: number; pages: number }): Screen {
  return {
    route: st.route,
    back,
    ...header(headerLeft, headerRight(st, page)),
    columns,
    structure: `text:${st.route.kind}:${columns.map(c => `${c.x}/${c.width}/${c.tone ?? ''}`).join(',')}`,
  }
}

function listScreen(st: ScreenState, back: Route | undefined, headerLeft: string, width: number, list: ReturnType<typeof paged>): Screen {
  return {
    route: st.route,
    back,
    ...header(headerLeft, headerRight(st, list)),
    list: { width, rows: list.rows.map(r => ({ ...r, label: clip(r.label, width - 24) })) },
    structure: `list:${width}:${list.rows.map(r => r.label).join('|')}`,
  }
}

// ---------- screens ----------

export function renderScreen(st: ScreenState): Screen {
  const s = st.summary
  if (st.setup) {
    const lines = [
      'Welcome to Rackglance.', '',
      ...wrap('To set it up, open Rackglance on your phone and follow the steps there.'),
      '', 'Tap to try a demo with sample data.', 'Double-tap to exit.',
    ]
    return textScreen({ ...st, route: HOME }, undefined, 'Rackglance', fullText(lines))
  }
  if (!s) {
    const lines = st.error
      ? ["Can't reach the relay.", '', ...wrap(st.error), '', 'Retrying every 15s.', 'Double-tap to exit.']
      : ['Fetching status...']
    return textScreen({ ...st, route: HOME }, undefined, 'Rackglance', fullText(lines))
  }
  switch (st.route.kind) {
    case 'home': return home(st, s, st.route.page)
    case 'node': return nodePage(st, s, st.route.name, st.route.page)
    case 'guest': return guestPage(st, s, st.route.vmid)
    case 'alerts': return alertsPage(st, s, st.route.page)
    case 'changes': return changesPage(st, st.route.page)
  }
}

function home(st: ScreenState, s: Summary, page: number): Screen {
  const t = s.totals
  type Item = { kind: 'alerts' } | { kind: 'changes' } | { kind: 'node'; node: NodeSummary }
  const items: Item[] = [{ kind: 'alerts' }, { kind: 'changes' }, ...s.nodes.map(node => ({ kind: 'node', node }) as const)]

  const list = paged(items, page, p => ({ kind: 'home', page: p }), (item): Row => {
    if (item.kind === 'alerts') {
      const [top, ...rest] = s.alerts
      const cell: Cell = top
        ? { kind: 'text', text: top.text + (rest.length ? `   +${rest.length} more` : ''), tone: top.level === 'crit' ? 'bright' : 'normal' }
        : { kind: 'text', text: 'none', tone: 'dim' }
      return { label: 'Alerts', cell, go: { kind: 'alerts', page: 0 } }
    }
    if (item.kind === 'changes') {
      const [latest] = st.changes
      let cell: Cell = { kind: 'text', text: 'none yet', tone: 'dim' }
      if (latest) {
        const when = latest.away ? 'while away' : `${duration((st.now.getTime() - latest.at) / 1000)} ago`
        cell = st.unseen
          ? { kind: 'text', text: latest.text + (st.unseen > 1 ? `   +${st.unseen - 1} new` : ''), tone: 'bright' }
          : { kind: 'text', text: `${latest.text}, ${when}`, tone: 'dim' }
      }
      return { label: 'Changes', cell, go: { kind: 'changes', page: 0 } }
    }
    const n = item.node
    if (!n.online) return { label: n.name, cell: { kind: 'text', text: 'OFFLINE', tone: 'bright' }, go: { kind: 'node', name: n.name, page: 0 } }
    const mem = ratio(n.mem, n.maxmem)
    const running = n.guests.filter(g => g.status === 'running').length
    return {
      label: n.name,
      cell: { kind: 'meters', cpu: n.cpu, mem, count: `${running}/${n.guests.length}` },
      go: { kind: 'node', name: n.name, page: 0 },
    }
  })
  return listScreen(st, undefined, `${st.demo ? 'Demo   ' : ''}${t.nodesOnline}/${t.nodes} nodes   ${t.guestsRunning}/${t.guests} guests up`, HOME_LIST_W, list)
}

function nodePage(st: ScreenState, s: Summary, name: string, page: number): Screen {
  const n = s.nodes.find(x => x.name === name)
  if (!n) return textScreen(st, HOME, name, fullText(['This node is no longer reported.'], 'dim'))
  const headerLeft = n.online
    ? `${n.name}   up ${duration(n.uptime)}   ${n.maxcpu} cores   ${size(n.mem)}/${size(n.maxmem)}`
    : `${n.name}   OFFLINE`
  if (!n.guests.length) return textScreen(st, HOME, headerLeft, fullText(['No guests on this node.'], 'dim'))

  const list = paged(n.guests, page, p => ({ kind: 'node', name, page: p }), (g): Row => {
    const note = g.lock ?? (g.ha && g.ha !== 'started' && g.ha !== 'stopped' ? `HA ${g.ha}` : undefined)
    const running = g.status === 'running'
    const cell: Cell = { kind: 'guest', type: g.kind, running, cpu: g.cpu, mem: size(g.mem), note: running ? note : (note ?? g.status) }
    return { label: `${markOf(g)} ${g.vmid} ${g.name}`, cell, go: { kind: 'guest', vmid: g.vmid } }
  })
  return listScreen(st, HOME, headerLeft, NODE_LIST_W, list)
}

export function findGuest(s: Summary, vmid: number): { node: NodeSummary; guest: GuestSummary } | undefined {
  for (const node of s.nodes) {
    const guest = node.guests.find(g => g.vmid === vmid)
    if (guest) return { node, guest }
  }
  return undefined
}

function backupLine(tasks: TaskSummary[], vmid: number, now: Date): string {
  const t = tasks.find(x => x.type === 'vzdump' && x.id === String(vmid))
  if (!t) return 'none in last 24h'
  const ago = `${duration(now.getTime() / 1000 - t.start)} ago`
  if (t.state === 'running') return `running, started ${ago}`
  return `${t.state === 'ok' ? 'OK' : t.state}, ${ago}`
}

function guestPage(st: ScreenState, s: Summary, vmid: number): Screen {
  const found = findGuest(s, vmid)
  if (!found) return textScreen(st, HOME, `Guest ${vmid}`, fullText(['This guest is no longer reported.'], 'dim'))
  const { node, guest: g } = found
  const pageOf = listPages(node.guests).findIndex(p => p.some(x => x.vmid === vmid))
  const back: Route = { kind: 'node', name: node.name, page: Math.max(0, pageOf) }

  const running = g.status === 'running'
  const rows: string[][] = [
    ['Status', running ? `running, up ${duration(g.uptime)}` : g.status],
    ['CPU', running ? `${pct(g.cpu)} of ${g.maxcpu} cores` : `${g.maxcpu} cores`],
    ['Memory', running ? `${size(g.mem)} of ${size(g.maxmem)} (${pct(ratio(g.mem, g.maxmem))})` : size(g.maxmem)],
    ['Disk', g.disk > 0 ? `${size(g.disk)} of ${size(g.maxdisk)} (${pct(ratio(g.disk, g.maxdisk))})` : g.kind === 'vm' && g.maxdisk ? `${size(g.maxdisk)} (no guest agent)` : '-'],
    ['Network', running ? `in ${size(g.netin)}, out ${size(g.netout)}` : '-'],
    ['Backup', backupLine(s.tasks ?? [], vmid, st.now)],
  ]
  if (g.lock) rows.push(['Lock', g.lock])
  if (g.ha) rows.push(['HA', g.ha])
  if (g.tags?.length && rows.length < TEXT_ROWS) rows.push(['Tags', g.tags.join(', ')])
  return textScreen(st, back, `${g.name}   ${g.kind} ${g.vmid} on ${node.name}`, textColumns([0, 110], rows.slice(0, TEXT_ROWS), ['dim', 'normal']))
}

function alertsPage(st: ScreenState, s: Summary, page: number): Screen {
  const pages = chunk(alertLines(s.alerts), TEXT_ROWS)
  const p = Math.min(Math.max(0, page), pages.length - 1)
  const lines = s.alerts.length ? pages[p] : ['No alerts.']
  return textScreen(st, HOME, `Alerts (${s.alerts.length})`, fullText(lines), { page: p, pages: pages.length })
}

export function changesPages(changes: Change[]): Change[][] {
  return chunk(changes, TEXT_ROWS)
}

function changesPage(st: ScreenState, page: number): Screen {
  const pages = changesPages(st.changes)
  const p = Math.min(Math.max(0, page), pages.length - 1)
  const rows = st.changes.length
    ? pages[p].map(c => [c.away ? 'away' : clock(new Date(c.at)), `${c.level === 'crit' ? '!! ' : c.level === 'warn' ? '! ' : ''}${c.text}`])
    : [['No changes seen yet.']]
  return textScreen(st, HOME, 'Changes', textColumns([0, 70], rows, ['dim', 'normal']), { page: p, pages: pages.length })
}

// How many pages a text route has (for swipe paging on text screens).
export function textPageCount(st: ScreenState): number {
  if (!st.summary) return 1
  if (st.route.kind === 'alerts') return chunk(alertLines(st.summary.alerts), TEXT_ROWS).length
  if (st.route.kind === 'changes') return changesPages(st.changes).length
  return 1
}

// Where a list page's cell images go: right of the list, aligned to its rows.
export function cellRegion(sc: Screen) {
  const x = LIST_X + sc.list!.width + 10
  return { x, y: BODY_Y, w: SCREEN.width - x - 8, h: sc.list!.rows.length * LIST_ROW_H }
}

// ---------- plain-text preview (tests and debugging) ----------

export function screenToText(sc: Screen, cursor = -1): string {
  const out: string[] = [sc.header, '']
  if (sc.list) {
    const w = cellRegion(sc).w
    sc.list.rows.forEach((r, i) => out.push(`${i === cursor ? '>' : ' '} ${r.label.padEnd(16)} ${rowView(r.cell, w).line}`))
    return out.join('\n')
  }
  const cols = sc.columns ?? []
  const rows = Math.max(0, ...cols.map(c => c.lines.length))
  for (let r = 0; r < rows; r++) {
    out.push(composeLine(cols.map(c => ({ text: c.lines[r] ?? '', x: c.x - MARGIN }))))
  }
  return out.join('\n')
}
