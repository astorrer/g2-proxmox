import type { ProxmoxConfig } from './proxmox.ts'

export interface RelayConfig {
  host: string
  port: number
  mock: boolean
  mockScenario: string
  mockCycleSec: number
  relayToken?: string
  allowedOrigins: string[] // ["*"] allows any origin
  cacheMs: number
  proxmox?: ProxmoxConfig
}

const bool = (v?: string) => v === '1' || v?.toLowerCase() === 'true'

export function loadConfig(env: NodeJS.ProcessEnv = process.env): RelayConfig {
  const mock = bool(env.MOCK)
  const cfg: RelayConfig = {
    host: env.HOST ?? '127.0.0.1',
    port: Number(env.PORT ?? 8787),
    mock,
    mockScenario: env.MOCK_SCENARIO || 'homelab',
    mockCycleSec: Number(env.MOCK_CYCLE_SEC ?? 30),
    relayToken: env.RELAY_TOKEN || undefined,
    allowedOrigins: (env.ALLOWED_ORIGINS ?? '*').split(',').map(s => s.trim()).filter(Boolean),
    cacheMs: Number(env.CACHE_MS ?? 5000),
  }
  if (!mock) {
    const missing = ['PVE_URL', 'PVE_TOKEN_ID', 'PVE_TOKEN_SECRET'].filter(k => !env[k])
    if (missing.length) {
      throw new Error(`Missing ${missing.join(', ')}. Set them, or run with MOCK=1 to use fake data.`)
    }
    cfg.proxmox = {
      url: env.PVE_URL!,
      tokenId: env.PVE_TOKEN_ID!,
      tokenSecret: env.PVE_TOKEN_SECRET!,
      insecureTls: bool(env.PVE_INSECURE_TLS),
      caFile: env.PVE_CA_FILE || undefined,
      timeoutMs: Number(env.PVE_TIMEOUT_MS ?? 5000),
    }
  }
  return cfg
}
