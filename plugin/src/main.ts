import {
  waitForEvenAppBridge,
  CreateStartUpPageContainer,
  ImageContainerProperty,
  ImageRawDataUpdate,
  ListContainerProperty,
  ListItemContainerProperty,
  MenuContainerProperty,
  MenuItemProperty,
  OsEventTypeList,
  RebuildPageContainer,
  TextContainerProperty,
  TextContainerUpgrade,
  type EvenAppBridge,
} from '@evenrealities/even_hub_sdk'
import type { Summary } from '../../relay/src/types.ts'
import { fetchSummary, type RelaySettings } from './api.ts'
import { diff, record, snapshot, type Change, type Snapshot } from './changes.ts'
import { demoHistory, demoSummary } from './demo.ts'
import { renderBars, renderPreview, type BarsImage } from './draw.ts'
import {
  BODY_Y, HEADER_H, HOME, LIST_ROW_H, LIST_X, MARGIN, SCREEN,
  cellRegion, renderScreen, rowView, textPageCount,
  type Route, type Screen, type ScreenState, type Tone,
} from './render.ts'
import { INSTALL_COMMAND, normalizeUrl } from './setup.ts'

// Glasses controls:
//   list pages   swipe moves the highlight, tap opens, double-tap goes back
//   text pages   swipe pages through long text, tap refreshes, double-tap goes back
//   Home         double-tap exits
//   menu         Refresh / Home (system context menu)
const REFRESH_MS = 15_000
const STORE_KEY = 'pve.state.v1'
const MENU = { refresh: 1, home: 2 }

const state = {
  summary: undefined as Summary | undefined,
  error: undefined as string | undefined,
  route: HOME as Route,
  // VITE_RELAY_URL and VITE_RELAY_TOKEN (plugin/.env.local) prefill the
  // settings in dev only, so the simulator can reach a relay. Packed builds
  // contain neither; the user enters both on the phone.
  settings: {
    url: (import.meta.env.DEV && import.meta.env.VITE_RELAY_URL) || '',
    token: (import.meta.env.DEV && import.meta.env.VITE_RELAY_TOKEN) || '',
  } as RelaySettings,
  snap: undefined as Snapshot | undefined,
  changes: [] as Change[],
  lastSeen: 0, // ms; changes after this count as "new"
  demoSince: 0, // ms when the demo started; 0 = not in the demo
}

let bridge: EvenAppBridge | undefined
let timer: ReturnType<typeof setInterval> | undefined

// ---------- storage (bridge storage on device, localStorage in a browser) ----------

async function load(key: string): Promise<string> {
  if (bridge) return (await bridge.getLocalStorage(key)) ?? ''
  try { return localStorage.getItem(key) ?? '' } catch { return '' }
}
async function save(key: string, value: string) {
  if (bridge) await bridge.setLocalStorage(key, value)
  else try { localStorage.setItem(key, value) } catch { /* private mode */ }
}

async function loadHistory() {
  try {
    const raw = await load(STORE_KEY)
    if (!raw) return
    const h = JSON.parse(raw) as { snap?: Snapshot; changes?: Change[]; lastSeen?: number }
    state.snap = h.snap
    state.changes = h.changes ?? []
    state.lastSeen = h.lastSeen ?? 0
  } catch (e) {
    console.warn('Ignoring unreadable history', e)
  }
}
// Demo changes must never end up in the real history.
const saveHistory = async () => {
  if (state.demoSince) return
  await save(STORE_KEY, JSON.stringify({ snap: state.snap, changes: state.changes, lastSeen: state.lastSeen }))
}

// ---------- screen ----------

function screenState(): ScreenState {
  return {
    summary: state.summary,
    route: state.route,
    now: new Date(),
    error: state.error,
    setup: needsSetup() && !state.demoSince,
    demo: !!state.demoSince,
    changes: state.changes,
    unseen: state.changes.filter(c => c.at > state.lastSeen).length,
  }
}

const currentScreen = () => renderScreen(screenState())

const menu = () => new MenuContainerProperty({
  menuItems: [
    new MenuItemProperty({ itemID: MENU.refresh, itemName: 'Refresh' }),
    new MenuItemProperty({ itemID: MENU.home, itemName: 'Home' }),
  ],
})

interface TextBox { id: number; name: string; x: number; y: number; w: number; h: number; text: string; capture?: boolean; tone?: Tone; border?: boolean; pad?: number }

// textColor 0..4 measures at about 70%, 77%, 77%, 90% and 100% brightness.
const BRIGHTNESS: Record<Tone, number> = { bright: 4, normal: 4, dim: 0 }

// Container ids: 1 header, 2 rule, 3 list, 4..9 row lines or text columns,
// 10.. bar image tiles. At most 8 text containers: header + rule + 6.
function textBoxes(sc: Screen): TextBox[] {
  const boxes: TextBox[] = [
    { id: 1, name: 'header', x: MARGIN, y: 0, w: SCREEN.width - 2 * MARGIN, h: HEADER_H, text: sc.header, pad: 6 },
    { id: 2, name: 'rule', x: MARGIN, y: HEADER_H - 1, w: SCREEN.width - 2 * MARGIN, h: 2, text: ' ', border: true },
  ]
  if (sc.list) {
    const region = cellRegion(sc)
    sc.list.rows.forEach((r, i) => {
      const v = rowView(r.cell, region.w)
      boxes.push({
        // A text line's centre sits ~14px below its container top; a list
        // row's centre is 20px below the row top. Offset by the difference.
        id: 4 + i, name: `row${i}`, x: region.x, y: BODY_Y + 6 + i * LIST_ROW_H, w: region.w, h: LIST_ROW_H - 4,
        text: v.line, tone: v.tone,
      })
    })
  } else {
    (sc.columns ?? []).forEach((c, i) => boxes.push({
      id: 4 + i, name: `col${i}`, x: c.x, y: BODY_Y + 2, w: c.width, h: SCREEN.height - BODY_Y - 2,
      text: c.lines.join('\n'), capture: i === 0, tone: c.tone,
    }))
  }
  return boxes
}

const toText = (b: TextBox) => new TextContainerProperty({
  xPosition: b.x, yPosition: b.y, width: b.w, height: b.h,
  borderWidth: b.border ? 1 : 0, borderColor: b.border ? 4 : 0, paddingLength: b.pad ?? 0,
  containerID: b.id, containerName: b.name,
  content: b.text || ' ', // empty content is rejected
  textColor: BRIGHTNESS[b.tone ?? 'normal'],
  isEventCapture: b.capture ? 1 : 0,
  zOrderIndex: Z.text + b.id,
})

// Stacking: bar images at the back, text in front. Their black background
// would otherwise hide text that shares rows with the bars. Once any
// container sets zOrderIndex, every one must, with unique values.
const Z = { image: 1, list: 10, text: 20 }

function pageFor(sc: Screen, bars: BarsImage | undefined) {
  const textObject = textBoxes(sc).map(toText)
  const listObject = sc.list
    ? [new ListContainerProperty({
        // Exactly as tall as its rows: the firmware centres a list vertically
        // in spare space, which would push rows out of line with the cells.
        xPosition: LIST_X, yPosition: BODY_Y, width: sc.list.width, height: sc.list.rows.length * LIST_ROW_H,
        borderWidth: 0, borderColor: 0, paddingLength: 0,
        containerID: 3, containerName: 'list', isEventCapture: 1, zOrderIndex: Z.list,
        itemContainer: new ListItemContainerProperty({
          itemCount: sc.list.rows.length,
          itemWidth: sc.list.width - 4,
          isItemSelectBorderEn: 1,
          itemName: sc.list.rows.map(r => r.label),
        }),
      })]
    : []
  const imageObject = (bars?.tiles ?? []).map((t, i) => new ImageContainerProperty({
    xPosition: bars!.x + t.x, yPosition: bars!.y + t.y, width: t.w, height: t.h,
    containerID: 10 + i, containerName: `img${i}`, zOrderIndex: Z.image + i,
  }))
  return {
    containerTotalNum: textObject.length + listObject.length + imageObject.length,
    textObject, listObject, imageObject, menuObject: menu(),
  }
}

let shown: { structure: string; texts: Map<number, string>; tiles: string[] } | undefined
let rebuildRetries = 0

// Serialize paints: a refresh and a tap must not interleave their sends.
let painting: Promise<void> = Promise.resolve()
function paint(): Promise<void> {
  painting = painting.then(paintNow).catch(e => console.error('paint failed', e))
  return painting
}

async function paintNow() {
  const sc = currentScreen()
  const bars = renderBars(sc)
  showPreview(sc, bars)
  if (!bridge) return

  const tiles = bars?.tiles ?? []
  const boxes = textBoxes(sc)
  const textKey = (b: TextBox) => `${b.tone ?? ''}|${b.text}`
  const structure = `${sc.structure}#${bars ? `${bars.x},${bars.y}:` : ''}${tiles.map(t => `${t.w}x${t.h}`).join(',')}`
  let pushTiles = tiles.map(() => true)
  if (!shown || shown.structure !== structure) {
    // New layout: replace the page (this also resets the list highlight).
    const page = pageFor(sc, bars)
    let ok = shown
      ? await bridge.rebuildPageContainer(new RebuildPageContainer(page))
      : (await bridge.createStartUpPageContainer(new CreateStartUpPageContainer(page))) === 0
    // A page can already exist if the web view reloaded (e.g. dev hot reload);
    // then the startup create fails and a rebuild is what's needed.
    if (!ok && !shown) ok = await bridge.rebuildPageContainer(new RebuildPageContainer(page))
    if (!ok) {
      // The firmware rejects rebuilds while the system menu is closing.
      // Leave the page marked dirty and try again shortly.
      console.warn('page build rejected, retrying:', sc.structure)
      shown = { structure: '(dirty)', texts: new Map(), tiles: [] }
      if (++rebuildRetries <= 5) setTimeout(() => void paint(), 400)
      return
    }
    rebuildRetries = 0
  } else {
    // Same layout: push only the text that changed, one send at a time.
    for (const b of boxes) {
      if (shown.texts.get(b.id) === textKey(b)) continue
      await bridge.textContainerUpgrade(new TextContainerUpgrade({
        containerID: b.id, containerName: b.name, content: b.text || ' ', textColor: BRIGHTNESS[b.tone ?? 'normal'],
      }))
    }
    pushTiles = tiles.map((t, i) => shown!.tiles[i] !== t.key)
  }
  // Images must go one at a time.
  for (const [i, t] of tiles.entries()) {
    if (!pushTiles[i]) continue
    const result = await bridge.updateImageRawData(new ImageRawDataUpdate({ containerID: 10 + i, containerName: `img${i}`, imageData: t.png }))
    if (result !== 'success') console.warn('image update failed:', result)
  }
  shown = { structure, texts: new Map(boxes.map(b => [b.id, textKey(b)])), tiles: tiles.map(t => t.key) }
}

// ---------- data ----------

const needsSetup = () => !state.settings.url || !state.settings.token

async function refresh() {
  if (needsSetup() && !state.demoSince) {
    setStatus(state.settings.url || state.settings.token ? 'Enter both the URL and token' : 'Not set up yet')
    await paint()
    return
  }
  const settings = state.settings
  try {
    const summary = state.demoSince ? demoSummary(state.demoSince, Date.now()) : await fetchSummary(settings)
    if (state.settings !== settings) return // saved new settings meanwhile
    const next = snapshot(summary)
    if (state.snap) {
      // The first diff after launch covers the time the app was closed.
      const away = !state.summary
      state.changes = record(state.changes, diff(state.snap, next), Date.now(), away)
    }
    state.snap = next
    state.summary = summary
    state.error = undefined
    void saveHistory()
  } catch (e) {
    if (state.settings !== settings) return
    state.error = (e as Error).message
  }
  const time = new Date().toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' })
  if (state.error) setStatus(state.error, 'error')
  else if (state.demoSince) setStatus('Demo, sample data', 'warn')
  else if (state.summary?.scenario) setStatus(`Mock data (${state.summary.scenario}), updated ${time}`, 'warn')
  else setStatus(`Connected, updated ${time}`, 'ok')
  await paint()
}

function startPolling() {
  if (timer) clearInterval(timer)
  void refresh()
  timer = setInterval(() => void refresh(), REFRESH_MS)
}

// ---------- demo ----------

function startDemo() {
  const now = Date.now()
  Object.assign(state, demoHistory(now), { demoSince: now, lastSeen: 0, route: HOME, summary: undefined, error: undefined })
  placeSetup()
  startPolling()
}

// Back to the real state: whatever history was stored, and no summary yet.
async function leaveDemo() {
  Object.assign(state, { demoSince: 0, snap: undefined, changes: [], lastSeen: 0, route: HOME, summary: undefined, error: undefined })
  await loadHistory()
}

// The history belongs to one relay. Changing or clearing the relay URL deletes
// it, so nothing about the old cluster stays on the phone (see PRIVACY.md).
async function forgetCluster() {
  Object.assign(state, { snap: undefined, changes: [], lastSeen: 0, route: HOME, summary: undefined, error: undefined })
  await save(STORE_KEY, '')
}

// ---------- navigation ----------

function go(route: Route) {
  state.route = route
  if (route.kind === 'changes') {
    state.lastSeen = Date.now()
    void saveHistory()
  }
  void paint()
}

function select(index: number) {
  const row = currentScreen().list?.rows[index]
  if (row) go(row.go)
}

function back() {
  const sc = currentScreen()
  if (sc.back) go(sc.back)
  else if (bridge) void bridge.shutDownPageContainer(1) // root page: system exit dialog
}

// Swipes on text pages page through long content.
function turnPage(delta: number) {
  const r = state.route
  if (r.kind !== 'alerts' && r.kind !== 'changes') return
  const pages = textPageCount(screenState())
  const page = Math.min(Math.max(0, r.page + delta), pages - 1)
  if (page !== r.page) go({ ...r, page })
}

// ---------- glasses events ----------

// CLICK_EVENT is 0 and protobuf drops zero fields, so a tap arrives with
// eventType undefined. Resolve the default only when the envelope exists.
function eventTypeOf(envelope?: { eventType?: OsEventTypeList }): OsEventTypeList | null {
  if (!envelope) return null
  return envelope.eventType ?? OsEventTypeList.CLICK_EVENT
}

function listen(b: EvenAppBridge) {
  const unsubscribe = b.onEvenHubEvent(event => {
    if (event.menuItemClickEvent) {
      const id = event.menuItemClickEvent.itemID
      if (id === MENU.refresh) void refresh()
      else if (id === MENU.home) go(HOME)
      return
    }
    const list = eventTypeOf(event.listEvent)
    const text = eventTypeOf(event.textEvent)
    const sys = eventTypeOf(event.sysEvent)
    const any = (t: OsEventTypeList) => list === t || text === t || sys === t

    if (any(OsEventTypeList.DOUBLE_CLICK_EVENT)) {
      back()
    } else if (list === OsEventTypeList.CLICK_EVENT) {
      select(event.listEvent?.currentSelectItemIndex ?? 0)
    } else if (text === OsEventTypeList.CLICK_EVENT || (sys === OsEventTypeList.CLICK_EVENT && !currentScreen().list)) {
      if (screenState().setup) startDemo()
      else void refresh()
    } else if (text === OsEventTypeList.SCROLL_BOTTOM_EVENT) {
      turnPage(+1)
    } else if (text === OsEventTypeList.SCROLL_TOP_EVENT) {
      turnPage(-1)
    } else if (sys === OsEventTypeList.SYSTEM_EXIT_EVENT || sys === OsEventTypeList.ABNORMAL_EXIT_EVENT) {
      if (timer) clearInterval(timer)
      unsubscribe()
    }
    // FOREGROUND_ENTER/EXIT (4/5) fire when the system menu opens and closes
    // over the app, so they are not a signal to pause refreshing.
  })
}

// ---------- phone-side page ----------
//
// The phone shows a read-only mirror of the glasses. Tapping a row opens it,
// on both. The glasses keep their own list highlight (the firmware doesn't
// report it), so the mirror doesn't draw one.

const $ = (id: string) => document.getElementById(id)

function showPreview(sc: Screen, bars?: BarsImage) {
  const host = $('mirror')
  if (!host) return
  host.replaceChildren(renderPreview(sc, bars))
  host.classList.toggle('tappable', !!sc.list)
  $('back')!.hidden = !sc.back
  const r = state.route
  const pages = r.kind === 'alerts' || r.kind === 'changes' ? textPageCount(screenState()) : 1
  $('paging')!.hidden = pages < 2
  if (pages > 1 && 'page' in r) {
    $('page-of')!.textContent = `${r.page + 1} / ${pages}`
    ;($('prev') as HTMLButtonElement).disabled = r.page === 0
    ;($('next') as HTMLButtonElement).disabled = r.page >= pages - 1
  }
}

function setStatus(text: string, kind: 'ok' | 'warn' | 'error' | 'idle' = 'idle') {
  const el = $('status')
  if (!el) return
  el.className = `status ${kind}`
  $('status-text')!.textContent = text
  el.title = text
}

// Before setup, the steps and the relay form come first and are open. In the
// demo they move below the mirror.
function placeSetup() {
  const setup = needsSetup()
  const demo = !!state.demoSince
  document.body.classList.toggle('setup', setup)
  document.body.classList.toggle('demo', demo)
  const relay = $('relay') as HTMLDetailsElement
  const before = setup && !demo ? $('demo-bar')! : $('version')!
  before.before($('steps')!, relay)
  relay.open = setup
}

// The clipboard API can be missing or blocked in a web view; fall back to the
// older copy command, and leave the text selected if that fails too.
async function copyCommand() {
  const button = $('copy')!
  let ok = false
  try {
    await navigator.clipboard.writeText(INSTALL_COMMAND)
    ok = true
  } catch {
    const range = document.createRange()
    range.selectNodeContents($('command')!)
    const selection = getSelection()
    selection?.removeAllRanges()
    selection?.addRange(range)
    try { ok = document.execCommand('copy') } catch { /* stays selected */ }
    if (ok) selection?.removeAllRanges()
  }
  button.textContent = ok ? 'Copied' : 'Selected, copy it by hand'
  setTimeout(() => { button.textContent = 'Copy command' }, 2500)
}

function bindPhoneUi() {
  $('version')!.textContent = `Rackglance ${__APP_VERSION__}`

  const host = $('relay-host')!
  const showHost = () => {
    try { host.textContent = new URL(state.settings.url).host } catch { host.textContent = 'not set' }
  }
  showHost()
  placeSetup()
  $('command')!.textContent = INSTALL_COMMAND
  $('copy')!.addEventListener('click', () => void copyCommand())
  $('demo-start')!.addEventListener('click', () => { startDemo(); scrollTo(0, 0) })
  $('demo-exit')!.addEventListener('click', async () => {
    await leaveDemo()
    placeSetup()
    startPolling()
  })

  const form = $('settings') as HTMLFormElement
  const url = form.elements.namedItem('url') as HTMLInputElement
  const token = form.elements.namedItem('token') as HTMLInputElement
  url.value = state.settings.url
  token.value = state.settings.token
  form.addEventListener('submit', async e => {
    e.preventDefault()
    const oldUrl = state.settings.url
    state.settings = { url: normalizeUrl(url.value), token: token.value.trim() }
    await save('relayUrl', state.settings.url)
    await save('relayToken', state.settings.token)
    url.value = state.settings.url
    if (state.demoSince) await leaveDemo()
    if (state.settings.url !== oldUrl) await forgetCluster()
    showHost()
    placeSetup()
    if (!needsSetup()) { setStatus('Saved, connecting...'); scrollTo(0, 0) }
    startPolling()
  })

  // Tapping a row in the mirror opens it, like tapping it on the glasses.
  $('mirror')!.addEventListener('click', e => {
    const sc = currentScreen()
    const canvas = (e.currentTarget as HTMLElement).querySelector('canvas')
    if (!sc.list || !canvas) return
    const box = canvas.getBoundingClientRect()
    const y = ((e.clientY - box.top) / box.height) * SCREEN.height
    const row = Math.floor((y - BODY_Y) / LIST_ROW_H)
    if (row >= 0 && row < sc.list.rows.length) select(row)
  })
  $('back')!.addEventListener('click', back)
  $('prev')!.addEventListener('click', () => turnPage(-1))
  $('next')!.addEventListener('click', () => turnPage(1))
}

async function connectBridge(ms = 2500): Promise<EvenAppBridge | undefined> {
  return Promise.race([waitForEvenAppBridge(), new Promise<undefined>(r => setTimeout(r, ms))])
}

async function main() {
  bridge = await connectBridge()
  state.settings.url = (await load('relayUrl')) || state.settings.url
  state.settings.token = (await load('relayToken')) || state.settings.token
  await loadHistory()
  bindPhoneUi()
  if (bridge) {
    await paint() // creates the startup page
    listen(bridge)
  } else {
    setStatus('Browser preview (no glasses connected)', 'warn')
  }
  startPolling()
}

void main()
