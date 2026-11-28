import type { Alert, GuestSummary, NodeSummary, Summary, TaskSummary } from './types.ts'

// Subset of an entry from GET /api2/json/cluster/resources.
export interface PveResource {
  id: string
  type: string // node | qemu | lxc | storage | pool | sdn | ...
  node?: string
  status?: string
  name?: string
  vmid?: number
  storage?: string
  cpu?: number
  maxcpu?: number
  mem?: number
  maxmem?: number
  disk?: number
  maxdisk?: number
  uptime?: number
  netin?: number
  netout?: number
  template?: number
  lock?: string
  hastate?: string
  tags?: string // semicolon-separated
}

// Subset of an entry from GET /api2/json/cluster/tasks.
export interface PveTask {
  upid: string
  node: string
  type: string
  id?: string
  status?: string // "OK", an error message, or absent while running
  starttime: number
  endtime?: number
}

export interface Thresholds {
  nodeCpu: number
  nodeMem: number
  storage: number
  taskWindowSec: number
}

export const DEFAULT_THRESHOLDS: Thresholds = {
  nodeCpu: 0.9,
  nodeMem: 0.9,
  storage: 0.85,
  taskWindowSec: 24 * 3600,
}

const MAX_TASKS = 50

// Plain names for Proxmox task types, used in alerts. Unknown types are
// shown as-is.
const TASK_NAMES: Record<string, string> = {
  vzdump: 'Backup',
  aptupdate: 'Package update',
  qmstart: 'Start', vzstart: 'Start',
  qmstop: 'Stop', vzstop: 'Stop',
  qmshutdown: 'Shutdown', vzshutdown: 'Shutdown',
  qmreboot: 'Reboot', vzreboot: 'Reboot',
  qmreset: 'Reset',
  qmsuspend: 'Suspend', vzsuspend: 'Suspend',
  qmresume: 'Resume', vzresume: 'Resume',
  qmigrate: 'Migration', vzmigrate: 'Migration',
  qmclone: 'Clone', vzclone: 'Clone',
  qmcreate: 'Create', vzcreate: 'Create',
  qmrestore: 'Restore', vzrestore: 'Restore',
  qmdestroy: 'Delete', vzdestroy: 'Delete',
  qmsnapshot: 'Snapshot', vzsnapshot: 'Snapshot',
  qmdelsnapshot: 'Snapshot delete', vzdelsnapshot: 'Snapshot delete',
  qmrollback: 'Rollback', vzrollback: 'Rollback',
  qmtemplate: 'Template', vztemplate: 'Template',
  'move-disk': 'Disk move', qmmove: 'Disk move',
  resize: 'Disk resize',
  imgcopy: 'Image copy',
  download: 'Download',
  startall: 'Start all', stopall: 'Stop all', migrateall: 'Migrate all',
  srvstart: 'Service start', srvstop: 'Service stop', srvrestart: 'Service restart', srvreload: 'Service reload',
  zfscreate: 'ZFS create', lvmcreate: 'LVM create', lvmthincreate: 'LVM-thin create', dircreate: 'Directory create',
  cephcreateosd: 'Ceph OSD create',
  'ha-manager': 'HA',
}

// "Backup failed: 201 nextcloud" for a guest, "Package update failed on pve" otherwise.
export function taskFailure(task: Pick<PveTask, 'type' | 'id' | 'node'>, guestNames: Map<string, string>): string {
  const what = TASK_NAMES[task.type] ?? task.type
  if (task.id && /^\d+$/.test(task.id)) {
    const name = guestNames.get(task.id)
    return `${what} failed: ${task.id}${name ? ` ${name}` : ''}`
  }
  return `${what} failed on ${task.node}`
}

const pct = (n: number) => `${Math.round(n * 100)}%`
const ratio = (used = 0, max = 0) => (max > 0 ? used / max : 0)

export function summarize(
  resources: PveResource[],
  tasks: PveTask[] = [],
  opts: { source?: Summary['source']; now?: Date; thresholds?: Thresholds } = {},
): Summary {
  const now = opts.now ?? new Date()
  const t = opts.thresholds ?? DEFAULT_THRESHOLDS
  const alerts: Alert[] = []

  const nodes = new Map<string, NodeSummary>()
  for (const r of resources) {
    if (r.type !== 'node' || !r.node) continue
    nodes.set(r.node, {
      name: r.node,
      online: r.status === 'online',
      cpu: r.cpu ?? 0,
      maxcpu: r.maxcpu ?? 0,
      mem: r.mem ?? 0,
      maxmem: r.maxmem ?? 0,
      uptime: r.uptime ?? 0,
      guests: [],
    })
  }

  for (const r of resources) {
    if ((r.type !== 'qemu' && r.type !== 'lxc') || r.template === 1 || !r.node) continue
    const guest: GuestSummary = {
      vmid: r.vmid ?? Number(r.id.split('/')[1] ?? 0),
      name: r.name ?? r.id,
      kind: r.type === 'qemu' ? 'vm' : 'ct',
      status: r.status ?? 'unknown',
      cpu: r.cpu ?? 0,
      maxcpu: r.maxcpu ?? 0,
      mem: r.mem ?? 0,
      maxmem: r.maxmem ?? 0,
      uptime: r.uptime ?? 0,
      disk: r.disk ?? 0,
      maxdisk: r.maxdisk ?? 0,
      netin: r.netin ?? 0,
      netout: r.netout ?? 0,
      ...(r.lock ? { lock: r.lock } : {}),
      ...(r.hastate ? { ha: r.hastate } : {}),
      ...(r.tags ? { tags: r.tags.split(/[;,\s]+/).filter(Boolean) } : {}),
    }
    let node = nodes.get(r.node)
    if (!node) {
      // Guest on a node the token can't see; still show it.
      node = { name: r.node, online: false, cpu: 0, maxcpu: 0, mem: 0, maxmem: 0, uptime: 0, guests: [] }
      nodes.set(r.node, node)
    }
    node.guests.push(guest)
    if (guest.ha === 'error' || guest.ha === 'fence') {
      alerts.push({ level: 'crit', text: `HA ${guest.ha}: ${guest.vmid} ${guest.name}` })
    }
  }

  for (const node of nodes.values()) {
    node.guests.sort((a, b) => Number(b.status === 'running') - Number(a.status === 'running') || a.vmid - b.vmid)
    if (!node.online) {
      alerts.push({ level: 'crit', text: `Node ${node.name} offline` })
      continue
    }
    if (node.cpu >= t.nodeCpu) alerts.push({ level: 'warn', text: `${node.name} CPU ${pct(node.cpu)}` })
    const mem = ratio(node.mem, node.maxmem)
    if (mem >= t.nodeMem) alerts.push({ level: 'warn', text: `${node.name} RAM ${pct(mem)}` })
  }

  for (const r of resources) {
    if (r.type !== 'storage' || r.status !== 'available') continue
    const used = ratio(r.disk, r.maxdisk)
    if (used >= t.storage) {
      alerts.push({ level: used >= 0.95 ? 'crit' : 'warn', text: `${r.storage} on ${r.node} ${pct(used)}` })
    }
  }

  const since = now.getTime() / 1000 - t.taskWindowSec
  const recent: TaskSummary[] = tasks
    .filter(task => task.starttime >= since)
    .sort((a, b) => b.starttime - a.starttime)
    .slice(0, MAX_TASKS)
    .map(task => ({
      type: task.type,
      ...(task.id ? { id: task.id } : {}),
      node: task.node,
      state: !task.status ? 'running' : task.status === 'OK' ? 'ok' : task.status.startsWith('WARNINGS') ? 'warnings' : 'failed',
      ...(task.status && task.status !== 'OK' && !task.status.startsWith('WARNINGS') ? { message: task.status } : {}),
      start: task.starttime,
      ...(task.endtime ? { end: task.endtime } : {}),
    }))
  const guestNames = new Map<string, string>()
  for (const r of resources) if (r.vmid !== undefined && r.name) guestNames.set(String(r.vmid), r.name)
  for (const task of tasks) {
    if (task.starttime < since || !task.status || task.status === 'OK') continue
    if (task.status.startsWith('WARNINGS')) continue
    alerts.push({ level: 'warn', text: taskFailure(task, guestNames) })
  }

  // Repeated identical alerts (e.g. a guest failing to start over and over) collapse to one line.
  const counts = new Map<string, { alert: Alert; n: number }>()
  for (const a of alerts) {
    const key = `${a.level}|${a.text}`
    const hit = counts.get(key)
    if (hit) hit.n++
    else counts.set(key, { alert: a, n: 1 })
  }
  const merged = [...counts.values()].map(({ alert, n }) => (n > 1 ? { ...alert, text: `${alert.text} (x${n})` } : alert))
  merged.sort((a, b) => Number(b.level === 'crit') - Number(a.level === 'crit'))

  const list = [...nodes.values()].sort((a, b) => a.name.localeCompare(b.name))
  const guests = list.flatMap(n => n.guests)
  return {
    version: 1,
    source: opts.source ?? 'proxmox',
    fetchedAt: now.toISOString(),
    totals: {
      nodesOnline: list.filter(n => n.online).length,
      nodes: list.length,
      guestsRunning: guests.filter(g => g.status === 'running').length,
      guests: guests.length,
    },
    nodes: list,
    alerts: merged,
    tasks: recent,
  }
}
