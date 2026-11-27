// Wire format served by the relay at GET /v1/summary.
// The plugin imports these types directly, so keep this file dependency-free.

export type AlertLevel = 'crit' | 'warn'

export interface Alert {
  level: AlertLevel
  text: string
}

export interface GuestSummary {
  vmid: number
  name: string
  kind: 'vm' | 'ct'
  status: string // running | stopped | paused | ...
  cpu: number // fraction of maxcpu, 0..1
  maxcpu: number
  mem: number // bytes
  maxmem: number // bytes
  uptime: number // seconds
  lock?: string // e.g. "backup", "snapshot", "migrate"
  ha?: string // HA state, if managed
}

export interface NodeSummary {
  name: string
  online: boolean
  cpu: number // 0..1
  maxcpu: number
  mem: number
  maxmem: number
  uptime: number
  guests: GuestSummary[]
}

export interface Summary {
  version: 1
  source: 'proxmox' | 'mock'
  scenario?: string // mock mode only
  fetchedAt: string // ISO timestamp
  totals: {
    nodesOnline: number
    nodes: number
    guestsRunning: number
    guests: number
  }
  nodes: NodeSummary[]
  alerts: Alert[]
}
