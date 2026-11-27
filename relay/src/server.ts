import http from 'node:http'
import { timingSafeEqual } from 'node:crypto'
import { loadConfig, type RelayConfig } from './config.ts'
import { ProxmoxClient } from './proxmox.ts'
import { SCENARIOS, resolveScenario, scenarioNames } from './mock.ts'
import { summarize } from './summarize.ts'
import type { Summary } from './types.ts'

export interface MockControl {
  current(): string
  set(name: string): void
}

export function createMockSource(cfg: RelayConfig): { source: () => Promise<Summary>; control: MockControl } {
  let selected = cfg.mockScenario
  resolveScenario(selected, Date.now()) // fail fast on a typo
  return {
    source: async () => {
      const now = Date.now()
      const { name, scenario } = resolveScenario(selected, now, cfg.mockCycleSec)
      const { resources, tasks } = scenario.build(now)
      return { ...summarize(resources, tasks, { source: 'mock', now: new Date(now) }), scenario: name }
    },
    control: {
      current: () => selected,
      set(name) {
        resolveScenario(name, Date.now())
        selected = name
      },
    },
  }
}

export function createSummarySource(cfg: RelayConfig): () => Promise<Summary> {
  if (cfg.mock) return createMockSource(cfg).source
  const pve = new ProxmoxClient(cfg.proxmox!)
  return async () => {
    const [resources, tasks] = await Promise.all([
      pve.resources(),
      // Task history is nice-to-have; don't fail the whole summary over it.
      pve.tasks().catch(() => []),
    ])
    return summarize(resources, tasks)
  }
}

function cached<T>(fn: () => Promise<T>, ttlMs: number) {
  let value: { at: number; data: T } | undefined
  let inflight: Promise<T> | undefined
  let generation = 0
  const get = async () => {
    if (value && Date.now() - value.at < ttlMs) return value.data
    if (!inflight) {
      const gen = generation
      inflight = fn()
        .then(data => {
          if (gen === generation) value = { at: Date.now(), data }
          return data
        })
        .finally(() => {
          if (gen === generation) inflight = undefined
        })
    }
    return inflight
  }
  // Drop the cached value, and stop an in-flight fetch from writing a stale one back.
  const clear = () => {
    generation++
    value = undefined
    inflight = undefined
  }
  return Object.assign(get, { clear })
}

function tokenOk(header: string | undefined, expected: string): boolean {
  const got = Buffer.from(header?.replace(/^Bearer\s+/i, '') ?? '')
  const want = Buffer.from(expected)
  return got.length === want.length && timingSafeEqual(got, want)
}

export function createServer(cfg: RelayConfig, getSummary?: () => Promise<Summary>) {
  let mock: MockControl | undefined
  if (!getSummary) {
    if (cfg.mock) {
      const m = createMockSource(cfg)
      getSummary = m.source
      mock = m.control
    } else {
      getSummary = createSummarySource(cfg)
    }
  }
  const summary = cached(getSummary, cfg.cacheMs)

  return http.createServer(async (req, res) => {
    const origin = req.headers.origin
    if (cfg.allowedOrigins.includes('*')) {
      res.setHeader('Access-Control-Allow-Origin', '*')
    } else if (origin && cfg.allowedOrigins.includes(origin)) {
      res.setHeader('Access-Control-Allow-Origin', origin)
      res.setHeader('Vary', 'Origin')
    }
    res.setHeader('Access-Control-Allow-Headers', 'Authorization')
    res.setHeader('Access-Control-Allow-Methods', 'GET, PUT, OPTIONS')
    res.setHeader('Access-Control-Max-Age', '600')

    const send = (status: number, body: unknown) => {
      res.writeHead(status, { 'Content-Type': 'application/json', 'Cache-Control': 'no-store' })
      res.end(JSON.stringify(body))
    }

    if (req.method === 'OPTIONS') {
      res.writeHead(204).end()
      return
    }
    const path = new URL(req.url ?? '/', 'http://relay').pathname

    if (req.method === 'GET' && path === '/health') {
      send(200, { ok: true, mock: cfg.mock })
      return
    }
    if (cfg.relayToken && !tokenOk(req.headers.authorization, cfg.relayToken)) {
      send(401, { error: 'unauthorized' })
      return
    }
    if (req.method === 'GET' && path === '/v1/summary') {
      try {
        send(200, await summary())
      } catch (e) {
        console.error('[relay] summary failed:', (e as Error).message)
        send(502, { error: 'proxmox_unreachable', message: (e as Error).message })
      }
      return
    }
    if (mock && path === '/mock/scenario' && req.method === 'GET') {
      const scenarios = Object.fromEntries(Object.entries(SCENARIOS).map(([k, v]) => [k, v.description]))
      send(200, { current: mock.current(), scenarios: { ...scenarios, cycle: `Rotate through scenarios every ${cfg.mockCycleSec}s` } })
      return
    }
    const m = path.match(/^\/mock\/scenario\/([a-z0-9-]+)$/)
    if (mock && m && req.method === 'PUT') {
      try {
        mock.set(m[1])
      } catch (e) {
        send(400, { error: 'unknown_scenario', message: (e as Error).message, scenarios: scenarioNames() })
        return
      }
      summary.clear()
      console.log(`[relay] mock scenario -> ${m[1]}`)
      send(200, { current: m[1] })
      return
    }
    send(404, { error: 'not_found' })
  })
}

if (import.meta.main) {
  const cfg = loadConfig()
  const server = createServer(cfg)
  server.listen(cfg.port, cfg.host, () => {
    const target = cfg.mock ? `mock data (scenario: ${cfg.mockScenario})` : cfg.proxmox!.url
    console.log(`[relay] listening on http://${cfg.host}:${cfg.port} -> ${target}`)
    if (cfg.mock) console.log(`[relay] switch scenarios: curl -X PUT http://${cfg.host}:${cfg.port}/mock/scenario/<name>  (${scenarioNames().join(', ')})`)
    if (!cfg.relayToken) console.log('[relay] RELAY_TOKEN not set: any client that can reach this port can read status')
  })
  const stop = () => server.close(() => process.exit(0))
  process.on('SIGINT', stop)
  process.on('SIGTERM', stop)
}
