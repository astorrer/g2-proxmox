import {
  waitForEvenAppBridge,
  CreateStartUpPageContainer,
  OsEventTypeList,
  RebuildPageContainer,
  TextContainerProperty,
  TextContainerUpgrade,
  type EvenAppBridge,
} from '@evenrealities/even_hub_sdk'
import type { Summary } from '../../relay/src/types.ts'
import { fetchSummary, type RelaySettings } from './api.ts'
import { BODY_Y, HEADER_H, SCREEN, renderScreen, sameView, screenToText, viewsFor, type Screen, type View } from './render.ts'

// Glasses controls:
//   swipe down / up  next / previous page (overview, alerts, one page per node)
//   tap              refresh now
//   double-tap       exit
const REFRESH_MS = 15_000

// Container ids: 1 = header left, 2 = header right, 3.. = body columns.
type Box = { id: number; name: string; x: number; y: number; w: number; h: number; text: string; capture?: boolean; dim?: boolean }

const state = {
  summary: undefined as Summary | undefined,
  error: undefined as string | undefined,
  view: { kind: 'overview' } as View,
  foreground: true,
  settings: { url: import.meta.env.VITE_RELAY_URL ?? '', token: '' } as RelaySettings,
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

// ---------- rendering ----------

function currentScreen(): Screen {
  const views = viewsFor(state.summary)
  let page = views.findIndex(v => sameView(v, state.view))
  if (page < 0) {
    page = 0
    state.view = views[0]
  }
  return renderScreen({ summary: state.summary, view: state.view, page, pages: views.length, now: new Date(), error: state.error })
}

function boxesFor(sc: Screen): Box[] {
  return [
    { id: 1, name: 'hdr-left', x: 0, y: 0, w: 400, h: HEADER_H, text: sc.headerLeft },
    { id: 2, name: 'hdr-right', x: 400, y: 0, w: SCREEN.width - 400, h: HEADER_H, text: sc.headerRight, dim: true },
    ...sc.columns.map((c, i) => ({
      id: 3 + i, name: `col${i}`, x: c.x, y: BODY_Y, w: c.width, h: SCREEN.height - BODY_Y,
      text: c.lines.join('\n'), capture: i === 0,
    })),
  ]
}

const toProperty = (b: Box) => new TextContainerProperty({
  xPosition: b.x, yPosition: b.y, width: b.w, height: b.h,
  borderWidth: 0, borderColor: 0, paddingLength: 4,
  containerID: b.id, containerName: b.name,
  content: b.text || ' ', // empty content is rejected
  textColor: b.dim ? 3 : 4,
  isEventCapture: b.capture ? 1 : 0,
})

let shown: { layout: string; columns: number; texts: Map<number, string> } | undefined

// Serialize paints: a refresh and a swipe must not interleave their sends.
let painting: Promise<void> = Promise.resolve()
function paint(): Promise<void> {
  painting = painting.then(paintNow).catch(e => console.error('paint failed', e))
  return painting
}

async function paintNow() {
  const sc = currentScreen()
  const mirror = document.getElementById('mirror')
  if (mirror) mirror.textContent = screenToText(sc)
  if (!bridge) return

  const boxes = boxesFor(sc)
  if (!shown || shown.layout !== sc.layout || shown.columns !== sc.columns.length) {
    // New geometry: replace the whole page.
    const page = { containerTotalNum: boxes.length, textObject: boxes.map(toProperty) }
    if (!shown) await bridge.createStartUpPageContainer(new CreateStartUpPageContainer(page))
    else await bridge.rebuildPageContainer(new RebuildPageContainer(page))
  } else {
    // Same geometry: push only the text that changed. Sends are sequential;
    // the BLE link doesn't like concurrent updates.
    for (const b of boxes) {
      if (shown.texts.get(b.id) === b.text) continue
      await bridge.textContainerUpgrade(new TextContainerUpgrade({ containerID: b.id, containerName: b.name, content: b.text || ' ' }))
    }
  }
  shown = { layout: sc.layout, columns: sc.columns.length, texts: new Map(boxes.map(b => [b.id, b.text])) }
}

async function refresh() {
  try {
    state.summary = await fetchSummary(state.settings)
    state.error = undefined
  } catch (e) {
    state.error = (e as Error).message
  }
  setStatus(state.error ? `Error: ${state.error}` : `Updated ${new Date().toLocaleTimeString()} (${state.summary?.scenario ? `mock: ${state.summary.scenario}` : state.summary?.source})`)
  await paint()
}

function startPolling() {
  stopPolling()
  void refresh()
  timer = setInterval(() => { if (state.foreground) void refresh() }, REFRESH_MS)
}
function stopPolling() {
  if (timer) clearInterval(timer)
  timer = undefined
}

function move(delta: number) {
  const views = viewsFor(state.summary)
  const i = Math.max(0, views.findIndex(v => sameView(v, state.view)))
  state.view = views[(i + delta + views.length) % views.length]
  void paint()
}

// ---------- glasses ----------

// CLICK_EVENT is 0 and protobuf drops zero fields, so a tap arrives with
// eventType undefined. Resolve the default only when the envelope exists.
function eventTypeOf(envelope?: { eventType?: OsEventTypeList }): OsEventTypeList | null {
  if (!envelope) return null
  return envelope.eventType ?? OsEventTypeList.CLICK_EVENT
}

async function startGlasses(b: EvenAppBridge) {
  await paint() // creates the startup page
  const unsubscribe = b.onEvenHubEvent(event => {
    const sys = eventTypeOf(event.sysEvent)
    const text = eventTypeOf(event.textEvent)
    const is = (t: OsEventTypeList) => sys === t || text === t

    if (is(OsEventTypeList.DOUBLE_CLICK_EVENT)) {
      void b.shutDownPageContainer(1)
    } else if (is(OsEventTypeList.CLICK_EVENT)) {
      void refresh()
    } else if (text === OsEventTypeList.SCROLL_BOTTOM_EVENT) {
      move(+1)
    } else if (text === OsEventTypeList.SCROLL_TOP_EVENT) {
      move(-1)
    } else if (sys === OsEventTypeList.FOREGROUND_EXIT_EVENT) {
      state.foreground = false
    } else if (sys === OsEventTypeList.FOREGROUND_ENTER_EVENT) {
      state.foreground = true
      void refresh()
    } else if (sys === OsEventTypeList.SYSTEM_EXIT_EVENT || sys === OsEventTypeList.ABNORMAL_EXIT_EVENT) {
      stopPolling()
      unsubscribe()
    }
  })
}

// ---------- phone-side settings page ----------

function setStatus(text: string) {
  const el = document.getElementById('status')
  if (el) el.textContent = text
}

function bindSettingsForm() {
  const form = document.getElementById('settings') as HTMLFormElement
  const url = form.elements.namedItem('url') as HTMLInputElement
  const token = form.elements.namedItem('token') as HTMLInputElement
  url.value = state.settings.url
  token.value = state.settings.token
  form.addEventListener('submit', async e => {
    e.preventDefault()
    state.settings = { url: url.value.trim().replace(/\/+$/, ''), token: token.value.trim() }
    await save('relayUrl', state.settings.url)
    await save('relayToken', state.settings.token)
    setStatus('Saved. Refreshing...')
    startPolling()
  })
  for (const [id, d] of [['prev', -1], ['next', 1]] as const) {
    document.getElementById(id)?.addEventListener('click', () => move(d))
  }
}

// waitForEvenAppBridge never resolves in a plain browser, so give up after a
// moment and run as a phone-only preview. That makes `npm run dev` useful on
// its own, before the simulator or glasses are involved.
async function connectBridge(ms = 2500): Promise<EvenAppBridge | undefined> {
  return Promise.race([waitForEvenAppBridge(), new Promise<undefined>(r => setTimeout(r, ms))])
}

async function main() {
  bridge = await connectBridge()
  state.settings.url = (await load('relayUrl')) || state.settings.url
  state.settings.token = await load('relayToken')
  bindSettingsForm()
  if (bridge) await startGlasses(bridge)
  else setStatus('No glasses bridge (browser preview).')
  startPolling()
}

void main()
