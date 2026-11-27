// "What changed since you last looked": compare compact snapshots of two
// summaries. Snapshots are small enough to persist between app launches, so
// changes that happened while the glasses were off still show up.

import type { Summary } from '../../relay/src/types.ts'

export interface Snapshot {
  at: number // ms
  nodes: Record<string, boolean> // name -> online
  guests: Record<string, { name: string; node: string; kind: string; status: string; uptime: number; lock?: string }>
  alerts: string[]
}

export type ChangeLevel = 'crit' | 'warn' | 'info'

export interface Change {
  at: number // ms; when we noticed it
  level: ChangeLevel
  text: string
  away?: boolean // happened while the app was closed
}

const stripCount = (text: string) => text.replace(/ \(x\d+\)$/, '')

export function snapshot(s: Summary): Snapshot {
  const guests: Snapshot['guests'] = {}
  for (const n of s.nodes) {
    for (const g of n.guests) {
      guests[g.vmid] = { name: g.name, node: n.name, kind: g.kind, status: g.status, uptime: g.uptime, ...(g.lock ? { lock: g.lock } : {}) }
    }
  }
  return {
    at: Date.parse(s.fetchedAt),
    nodes: Object.fromEntries(s.nodes.map(n => [n.name, n.online])),
    guests,
    // Node-offline alerts duplicate the node change, so leave them out.
    alerts: [...new Set(s.alerts.map(a => stripCount(a.text)).filter(t => !/^Node \S+ offline$/.test(t)))],
  }
}

export function diff(prev: Snapshot, next: Snapshot): Omit<Change, 'at'>[] {
  const out: Omit<Change, 'at'>[] = []
  const add = (level: ChangeLevel, text: string) => out.push({ level, text })

  for (const [name, online] of Object.entries(next.nodes)) {
    const was = prev.nodes[name]
    if (was === undefined) add('info', `${name} joined the cluster`)
    else if (was && !online) add('crit', `${name} went offline`)
    else if (!was && online) add('info', `${name} back online`)
  }
  for (const name of Object.keys(prev.nodes)) {
    if (!(name in next.nodes)) add('warn', `${name} left the cluster`)
  }

  for (const [id, g] of Object.entries(next.guests)) {
    const p = prev.guests[id]
    if (!p) {
      add('info', `New ${g.kind} ${id} ${g.name} on ${g.node}`)
      continue
    }
    // Guests on a node that went offline turn "unknown"; the node change covers that.
    const nodeDown = next.nodes[g.node] === false
    if (p.status !== g.status && !nodeDown && g.status !== 'unknown' && p.status !== 'unknown') {
      if (g.status === 'running') add('info', `${g.name} started`)
      else if (p.status === 'running') add('warn', `${g.name} ${g.status}`)
      else add('info', `${g.name} ${g.status}`)
    } else if (p.status === 'running' && g.status === 'running' && g.uptime + 5 < p.uptime) {
      // Uptime went backwards: it restarted between polls.
      add('warn', `${g.name} restarted`)
    }
    if (p.node !== g.node && !nodeDown) add('info', `${g.name} moved to ${g.node}`)
    if (p.lock !== g.lock) {
      if (g.lock) add('info', `${g.name}: ${g.lock} started`)
      else if (p.lock) add('info', `${g.name}: ${p.lock} finished`)
    }
  }
  for (const [id, p] of Object.entries(prev.guests)) {
    if (!(id in next.guests)) add('info', `${p.kind} ${id} ${p.name} removed`)
  }

  const before = new Set(prev.alerts)
  const after = new Set(next.alerts)
  for (const a of next.alerts) if (!before.has(a)) add('warn', `Alert: ${a}`)
  for (const a of prev.alerts) if (!after.has(a)) add('info', `Cleared: ${a}`)

  return out
}

export const MAX_CHANGES = 40

// Appends new changes (newest first) and trims the log.
export function record(log: Change[], changes: Omit<Change, 'at'>[], at: number, away = false): Change[] {
  if (!changes.length) return log
  const stamped = changes.map(c => ({ ...c, at, ...(away ? { away: true } : {}) }))
  return [...stamped.reverse(), ...log].slice(0, MAX_CHANGES)
}
