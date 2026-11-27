import http from 'node:http'
import { timingSafeEqual } from 'node:crypto'
import { loadConfig, type RelayConfig } from './config.ts'
import { ProxmoxClient } from './proxmox.ts'
import { mockResources, mockTasks } from './mock.ts'
import { summarize } from './summarize.ts'
import type { Summary } from './types.ts'

export function createSummarySource(cfg: RelayConfig): () => Promise<Summary> {
  if (cfg.mock) {
    return async () => summarize(mockResources(), mockTasks(), { source: 'mock' })
  }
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

function cached<T>(fn: () => Promise<T>, ttlMs: number): () => Promise<T> {
  let value: { at: number; data: T } | undefined
  let inflight: Promise<T> | undefined
  return async () => {
    if (value && Date.now() - value.at < ttlMs) return value.data
    inflight ??= fn()
      .then(data => ((value = { at: Date.now(), data }), data))
      .finally(() => (inflight = undefined))
    return inflight
  }
}

function tokenOk(header: string | undefined, expected: string): boolean {
  const got = Buffer.from(header?.replace(/^Bearer\s+/i, '') ?? '')
  const want = Buffer.from(expected)
  return got.length === want.length && timingSafeEqual(got, want)
}

export function createServer(cfg: RelayConfig, getSummary = createSummarySource(cfg)) {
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
    res.setHeader('Access-Control-Allow-Methods', 'GET, OPTIONS')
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
    send(404, { error: 'not_found' })
  })
}

if (import.meta.main) {
  const cfg = loadConfig()
  const server = createServer(cfg)
  server.listen(cfg.port, cfg.host, () => {
    const target = cfg.mock ? 'mock data' : cfg.proxmox!.url
    console.log(`[relay] listening on http://${cfg.host}:${cfg.port} -> ${target}`)
    if (!cfg.relayToken) console.log('[relay] RELAY_TOKEN not set: any client that can reach this port can read status')
  })
  const stop = () => server.close(() => process.exit(0))
  process.on('SIGINT', stop)
  process.on('SIGTERM', stop)
}
