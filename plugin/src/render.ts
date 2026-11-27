// Pure layout for the 576x288 glasses display.
// No SDK imports here, so this runs in tests and in the phone-side preview.
//
// The firmware has one proportional font with no size control, and it drops
// glyphs it doesn't have. So text is plain ASCII, and tables are built from
// one text container per column at fixed pixel offsets: padding with spaces
// can't line anything up.
//
// Measured in the simulator: lines are 26px apart, and an average glyph is
// about 9.5px wide. CHAR_PX is deliberately pessimistic.

import type { Alert, GuestSummary, NodeSummary, Summary } from '../../relay/src/types.ts'

export const SCREEN = { width: 576, height: 288 }
export const HEADER_H = 40
export const BODY_Y = 44
export const ROWS = 8 // body lines per page, including the column-title row
export const CHAR_PX = 10.5
export const MAX_COLUMNS = 6 // 8 text containers max: 2 header + 6 body

export interface Column {
  x: number
  width: number
  lines: string[]
}

export interface Screen {
  layout: string // same layout => same container geometry => update text in place
  headerLeft: string
  headerRight: string
  columns: Column[] // columns[0] always spans the full width and captures input
}

export type View =
  | { kind: 'overview' }
  | { kind: 'alerts'; part: number }
  | { kind: 'node'; name: string; part: number }

const GiB = 1024 ** 3
const pct = (f: number) => `${Math.round(f * 100)}%`
const ratio = (used: number, max: number) => (max > 0 ? used / max : 0)
const gib = (b: number) => (b >= 10 * GiB ? `${Math.round(b / GiB)}G` : `${(b / GiB).toFixed(1)}G`)
const fits = (px: number) => Math.floor(px / CHAR_PX)
const clip = (s: string, px: number) => {
  const n = fits(px)
  return s.length > n ? s.slice(0, n - 1) + '~' : s
}
const chunk = <T>(xs: T[], n: number): T[][] => {
  const out: T[][] = []
  for (let i = 0; i < xs.length; i += n) out.push(xs.slice(i, i + n))
  return out.length ? out : [[]]
}

export function bar(f: number, width = 6): string {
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

export function wrap(text: string, px = SCREEN.width - 16): string[] {
  const cols = fits(px)
  const out: string[] = []
  let line = ''
  for (const word of text.split(/\s+/).filter(Boolean)) {
    if (line && line.length + 1 + word.length > cols) {
      out.push(line)
      line = word
    } else {
      line = line ? `${line} ${word}` : word
    }
  }
  if (line) out.push(line)
  return out.map(l => clip(l, px))
}

// ---------- pages ----------

const alertLines = (alerts: Alert[]) => alerts.flatMap(a => wrap(`${a.level === 'crit' ? '!!' : '!'} ${a.text}`))
const guestRows = ROWS - 1

export function viewsFor(s: Summary | undefined): View[] {
  if (!s) return [{ kind: 'overview' }]
  const views: View[] = [{ kind: 'overview' }]
  if (s.alerts.length) {
    chunk(alertLines(s.alerts), ROWS).forEach((_, part) => views.push({ kind: 'alerts', part }))
  }
  for (const n of s.nodes) {
    chunk(n.guests, guestRows).forEach((_, part) => views.push({ kind: 'node', name: n.name, part }))
  }
  return views
}

export function sameView(a: View, b: View): boolean {
  if (a.kind !== b.kind) return false
  if (a.kind === 'overview') return true
  if (a.kind === 'alerts') return a.part === (b as typeof a).part
  return a.name === (b as typeof a).name && a.part === (b as typeof a).part
}

// ---------- screens ----------

export interface ScreenState {
  summary?: Summary
  view: View
  page: number // 0-based
  pages: number
  now: Date
  error?: string
}

function headerRight(st: ScreenState): string {
  const pager = `${st.page + 1}/${st.pages}`
  const s = st.summary
  if (!s) return pager
  const age = (st.now.getTime() - new Date(s.fetchedAt).getTime()) / 1000
  const when = st.error || age > 90 ? `STALE ${duration(age)}` : clock(new Date(s.fetchedAt))
  const warn = s.alerts.length ? `!${s.alerts.length}  ` : ''
  return `${warn}${when}  ${pager}`
}

function fullWidth(lines: string[]): Column {
  return { x: 0, width: SCREEN.width, lines }
}

// Overlays narrower columns on top of the full-width first column. Rows
// where only column 0 has text (alerts, notes) can then run the full width.
function table(xs: number[], rows: string[][]): Column[] {
  return xs.map((x, i) => {
    const cell = (xs[i + 1] ?? SCREEN.width) - x - 8 // keep a gap before the next column
    return {
      x,
      width: i === 0 ? SCREEN.width : cell + 8,
      lines: rows.map(r => {
        if (!r[i]) return ''
        const spans = i === 0 && r.length === 1
        return clip(r[i], spans ? SCREEN.width - 16 : cell)
      }),
    }
  })
}

function nodeRow(n: NodeSummary): string[] {
  if (!n.online) return [n.name, 'OFFLINE']
  const mem = ratio(n.mem, n.maxmem)
  const running = n.guests.filter(g => g.status === 'running').length
  return [n.name, `${bar(n.cpu)} ${pct(n.cpu)}`, `${bar(mem)} ${pct(mem)}`, `${running}/${n.guests.length}`]
}

function guestRow(g: GuestSummary): string[] {
  const mark = g.lock ? '*' : g.status === 'running' ? '+' : g.status === 'paused' ? '~' : '-'
  const head = [`${mark} ${g.vmid}`, g.name, g.kind]
  if (g.status !== 'running') return [...head, '', '', g.lock ?? g.status]
  return [...head, pct(g.cpu), gib(g.mem), g.lock ?? '']
}

export function renderScreen(st: ScreenState): Screen {
  const s = st.summary
  const right = headerRight(st)

  if (!s) {
    const lines = st.error
      ? ["Can't reach the relay.", '', ...wrap(st.error), '', 'Tap to retry. Double-tap to exit.']
      : ['Fetching status...']
    return { layout: 'message', headerLeft: 'PVE Status', headerRight: right, columns: [fullWidth(lines)] }
  }

  const v = st.view
  if (v.kind === 'overview') {
    const t = s.totals
    const rows = [['node', 'cpu', 'mem', 'guests'], ...s.nodes.map(nodeRow)]
    const room = ROWS - rows.length - 1
    const notes = st.error ? wrap(`Refresh failed: ${st.error}`) : alertLines(s.alerts)
    if (room > 0 && notes.length) {
      rows.push([''])
      const shown = notes.length > room ? [...notes.slice(0, room - 1), `+${notes.length - room + 1} more, swipe down`] : notes
      for (const line of shown) rows.push([line])
    }
    return {
      layout: 'overview',
      headerLeft: `${t.nodesOnline}/${t.nodes} nodes   ${t.guestsRunning}/${t.guests} guests up`,
      headerRight: right,
      columns: table([0, 120, 270, 420], rows),
    }
  }

  if (v.kind === 'alerts') {
    const parts = chunk(alertLines(s.alerts), ROWS)
    const total = parts.length > 1 ? ` (${v.part + 1}/${parts.length})` : ''
    return {
      layout: 'message',
      headerLeft: `Alerts${total}`,
      headerRight: right,
      columns: [fullWidth(parts[v.part] ?? [])],
    }
  }

  const n = s.nodes.find(x => x.name === v.name)
  if (!n) return { layout: 'message', headerLeft: v.name, headerRight: right, columns: [fullWidth(['Node is gone.'])] }
  const parts = chunk(n.guests, guestRows)
  const more = parts.length > 1 ? ` (${v.part + 1}/${parts.length})` : ''
  const left = n.online
    ? `${n.name}${more}   up ${duration(n.uptime)}   ${n.maxcpu} cores   ${gib(n.mem)}/${gib(n.maxmem)}`
    : `${n.name}${more}   OFFLINE`
  const guests = parts[v.part] ?? []
  const rows = [['id', 'name', '', 'cpu', 'mem', ''], ...(guests.length ? guests.map(guestRow) : [['(no guests)']])]
  return {
    layout: 'node',
    headerLeft: left,
    headerRight: right,
    columns: table([0, 80, 260, 310, 380, 460], rows),
  }
}

// Plain-text approximation for the phone preview (and for eyeballing in tests).
export function screenToText(sc: Screen): string {
  const rows = Math.max(...sc.columns.map(c => c.lines.length))
  const out: string[] = [`${sc.headerLeft}  |  ${sc.headerRight}`, '']
  for (let r = 0; r < rows; r++) {
    let line = ''
    for (const c of sc.columns) {
      const text = c.lines[r] ?? ''
      if (!text) continue
      const at = Math.round(c.x / CHAR_PX)
      line = line.padEnd(at) + text
    }
    out.push(line.trimEnd())
  }
  return out.join('\n')
}
