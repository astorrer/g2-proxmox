import https from 'node:https'
import { readFileSync } from 'node:fs'
import type { PveResource, PveTask } from './summarize.ts'

export interface ProxmoxConfig {
  url: string // e.g. https://pve1.lan:8006
  tokenId: string // user@realm!tokenname
  tokenSecret: string
  insecureTls: boolean // accept Proxmox's default self-signed cert
  caFile?: string // or trust a specific CA (preferred)
  timeoutMs: number
}

export class ProxmoxClient {
  private agent: https.Agent
  private base: URL
  private cfg: ProxmoxConfig

  constructor(cfg: ProxmoxConfig) {
    this.cfg = cfg
    this.base = new URL('/api2/json/', cfg.url)
    this.agent = new https.Agent({
      keepAlive: true,
      rejectUnauthorized: !cfg.insecureTls,
      ...(cfg.caFile ? { ca: readFileSync(cfg.caFile) } : {}),
    })
  }

  get<T>(path: string): Promise<T> {
    const url = new URL(path.replace(/^\//, ''), this.base)
    return new Promise((resolve, reject) => {
      const req = https.request(
        url,
        {
          method: 'GET',
          agent: this.agent,
          timeout: this.cfg.timeoutMs,
          headers: {
            Authorization: `PVEAPIToken=${this.cfg.tokenId}=${this.cfg.tokenSecret}`,
            Accept: 'application/json',
          },
        },
        res => {
          const chunks: Buffer[] = []
          res.on('data', c => chunks.push(c))
          res.on('end', () => {
            const body = Buffer.concat(chunks).toString('utf8')
            if (res.statusCode !== 200) {
              reject(new Error(`Proxmox ${res.statusCode} on ${url.pathname}: ${res.statusMessage ?? ''}`.trim()))
              return
            }
            try {
              resolve((JSON.parse(body) as { data: T }).data)
            } catch (e) {
              reject(new Error(`Bad JSON from Proxmox on ${url.pathname}: ${(e as Error).message}`))
            }
          })
        },
      )
      req.on('timeout', () => req.destroy(new Error(`Proxmox timeout on ${url.pathname}`)))
      req.on('error', reject)
      req.end()
    })
  }

  resources(): Promise<PveResource[]> {
    return this.get<PveResource[]>('cluster/resources')
  }

  tasks(): Promise<PveTask[]> {
    return this.get<PveTask[]>('cluster/tasks')
  }
}
