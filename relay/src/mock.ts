import type { PveResource, PveTask } from './summarize.ts'

// A fake homelab so the whole stack can be built and tested without Proxmox.
// Values drift over time so you can see the glasses refresh.
//
// Pick a scenario with MOCK_SCENARIO=<name>, or switch at runtime:
//   curl -X PUT http://127.0.0.1:8787/mock/scenario/node-down
// The data mirrors what /cluster/resources and /cluster/tasks return.

const GiB = 1024 ** 3

export interface MockData {
  resources: PveResource[]
  tasks: PveTask[]
}

export interface Scenario {
  description: string
  // Throwing simulates Proxmox being unreachable (the relay answers 502).
  build(now: number): MockData
}

function wave(seed: number, base: number, swing: number, now: number) {
  const v = base + swing * Math.sin(now / 20_000 + seed)
  return Math.min(1, Math.max(0, v))
}

// ---------- building blocks ----------

const uptime = (days: number, now: number) => Math.floor(days * 86400 + now / 1000) % (90 * 86400)

function node(now: number, name: string, seed: number, cpu: number, memFrac: number, maxmemGiB: number, cores: number): PveResource {
  return {
    id: `node/${name}`, type: 'node', node: name, status: 'online',
    cpu: wave(seed, cpu, Math.min(0.08, cpu / 2), now), maxcpu: cores,
    mem: wave(seed + 1, memFrac, 0.02, now) * maxmemGiB * GiB, maxmem: maxmemGiB * GiB,
    uptime: uptime(seed * 7 + 3, now),
  }
}

function guest(
  now: number, type: 'qemu' | 'lxc', node: string, vmid: number, name: string, status: string,
  cpu: number, memGiB: number, maxmemGiB: number, extra: Partial<PveResource> = {},
): PveResource {
  const running = status === 'running'
  return {
    id: `${type}/${vmid}`, type, node, vmid, name, status,
    cpu: running ? wave(vmid, cpu, cpu / 2, now) : 0,
    maxcpu: type === 'qemu' ? 4 : 2,
    mem: running ? memGiB * GiB : 0, maxmem: maxmemGiB * GiB,
    uptime: running ? uptime(vmid % 30, now) : 0,
    // Containers always report disk use; VMs only with the guest agent (simulate that for odd vmids).
    disk: type === 'lxc' || vmid % 2 ? (0.3 + (vmid % 5) * 0.1) * maxmemGiB * 4 * GiB : 0,
    maxdisk: maxmemGiB * 4 * GiB,
    netin: running ? (vmid % 7 + 1) * 0.37 * GiB : 0,
    netout: running ? (vmid % 5 + 1) * 0.11 * GiB : 0,
    template: 0,
    ...extra,
  }
}

function storage(node: string, name: string, usedFrac: number, sizeGiB: number): PveResource {
  return {
    id: `storage/${node}/${name}`, type: 'storage', node, storage: name, status: 'available',
    disk: usedFrac * sizeGiB * GiB, maxdisk: sizeGiB * GiB,
  }
}

function task(now: number, node: string, type: string, id: string, status: string | undefined, agoSec: number, upid = `${node}:${type}:${id}:${agoSec}`): PveTask {
  const start = Math.floor(now / 1000) - agoSec
  return { upid: `UPID:${upid}`, node, type, id, starttime: start, ...(status ? { status, endtime: start + 60 } : {}) }
}

// The healthy baseline every scenario starts from.
function baseline(now: number): MockData {
  return {
    resources: [
      node(now, 'pve1', 1, 0.31, 0.64, 64, 16),
      node(now, 'pve2', 2, 0.12, 0.41, 32, 8),
      node(now, 'pve3', 3, 0.05, 0.22, 32, 8),

      guest(now, 'qemu', 'pve1', 100, 'truenas', 'running', 0.08, 15.6, 16),
      guest(now, 'lxc', 'pve1', 101, 'jellyfin', 'running', 0.2, 1.9, 4),
      guest(now, 'lxc', 'pve1', 102, 'immich', 'running', 0.12, 3.1, 6),
      guest(now, 'qemu', 'pve1', 103, 'win11', 'stopped', 0, 0, 8),
      guest(now, 'lxc', 'pve2', 200, 'adguard', 'running', 0.01, 0.2, 0.5),
      guest(now, 'lxc', 'pve2', 201, 'home-assistant', 'running', 0.04, 1.4, 2),
      guest(now, 'qemu', 'pve2', 202, 'k3s-node1', 'running', 0.15, 5.2, 8),
      guest(now, 'lxc', 'pve3', 300, 'tailscale-exit', 'running', 0.01, 0.1, 0.5),
      guest(now, 'qemu', 'pve3', 301, 'k3s-node2', 'running', 0.1, 4.4, 8),
      guest(now, 'qemu', 'pve3', 9000, 'debian-tmpl', 'stopped', 0, 0, 2, { template: 1 }),

      storage('pve1', 'local-zfs', 0.62, 900),
      storage('pve2', 'local-lvm', 0.38, 400),
      storage('pve3', 'local-lvm', 0.52, 400),
    ],
    tasks: [
      task(now, 'pve1', 'vzdump', '101', 'OK', 3 * 3600),
      task(now, 'pve2', 'vzdump', '201', 'OK', 3 * 3600),
    ],
  }
}

type Patch = Partial<PveResource> | ((r: PveResource) => Partial<PveResource>)

// Applies patches to resources by id ("node/pve3", "lxc/101", "storage/pve1/local-zfs").
function patch(data: MockData, patches: Record<string, Patch>): MockData {
  return {
    ...data,
    resources: data.resources.map(r => {
      const p = patches[r.id]
      if (!p) return r
      return { ...r, ...(typeof p === 'function' ? p(r) : p) }
    }),
  }
}

const offline: Partial<PveResource> = { status: 'offline', cpu: undefined, mem: undefined, uptime: undefined }
const crashed: Partial<PveResource> = { status: 'stopped', cpu: 0, mem: 0, uptime: 0 }

// ---------- scenarios ----------

export const SCENARIOS: Record<string, Scenario> = {
  homelab: {
    description: 'Typical day: one pool filling up, one failed backup, one backup in progress',
    build(now) {
      const d = patch(baseline(now), {
        'storage/pve1/local-zfs': { disk: 0.91 * 900 * GiB },
        'qemu/202': { lock: 'backup' },
      })
      d.tasks = [
        task(now, 'pve2', 'vzdump', '201', 'job errors', 3 * 3600),
        task(now, 'pve1', 'vzdump', '101', 'OK', 3 * 3600),
        task(now, 'pve2', 'vzdump', '202', undefined, 240),
      ]
      return d
    },
  },

  healthy: {
    description: 'Everything fine: no alerts, no locks',
    build: baseline,
  },

  'node-down': {
    description: 'pve3 lost power: node offline, its guests and storage unknown',
    build(now) {
      const d = patch(baseline(now), {
        'node/pve3': offline,
        'lxc/300': { status: 'unknown', cpu: 0, mem: 0, uptime: 0 },
        'qemu/301': { status: 'unknown', cpu: 0, mem: 0, uptime: 0 },
        'storage/pve3/local-lvm': { status: 'unknown' },
      })
      return d
    },
  },

  'guest-crash': {
    description: 'jellyfin crashed and will not start; truenas HA in error state',
    build(now) {
      const d = patch(baseline(now), {
        'lxc/101': crashed,
        'qemu/100': { hastate: 'error' },
      })
      d.tasks.push(
        task(now, 'pve1', 'vzstart', '101', 'startup for container \'101\' failed', 120),
        task(now, 'pve1', 'vzstart', '101', 'startup for container \'101\' failed', 60, 'pve1:vzstart:101:retry'),
      )
      return d
    },
  },

  'backup-running': {
    description: 'Nightly backup in progress: guests locked, CPU elevated',
    build(now) {
      const d = patch(baseline(now), {
        'node/pve1': r => ({ cpu: wave(1, 0.72, 0.1, now), mem: (r.maxmem ?? 0) * 0.78 }),
        'qemu/100': { lock: 'backup' },
        'lxc/102': { lock: 'backup' },
        'lxc/201': { lock: 'snapshot' },
      })
      d.tasks.push(task(now, 'pve1', 'vzdump', '', undefined, 600))
      return d
    },
  },

  overloaded: {
    description: 'pve1 pegged: CPU and RAM near 100%, a pool nearly full',
    build(now) {
      return patch(baseline(now), {
        'node/pve1': r => ({ cpu: wave(1, 0.96, 0.03, now), mem: (r.maxmem ?? 0) * 0.94 }),
        'lxc/102': { cpu: 0.98 },
        'storage/pve1/local-zfs': { disk: 0.97 * 900 * GiB },
        'storage/pve2/local-lvm': { disk: 0.88 * 400 * GiB },
      })
    },
  },

  big: {
    description: 'Large node with 20 guests and long names (tests paging and clipping)',
    build(now) {
      const d = baseline(now)
      const names = ['postgres-primary-database', 'gitea', 'nextcloud-aio-mastercontainer', 'vaultwarden', 'paperless-ngx',
        'uptime-kuma', 'grafana', 'prometheus', 'loki', 'mosquitto', 'zigbee2mqtt', 'frigate-nvr', 'plex', 'sonarr',
        'radarr', 'prowlarr', 'qbittorrent', 'syncthing', 'minecraft-server-survival', 'docker-host']
      names.forEach((name, i) => {
        const vmid = 1100 + i
        d.resources.push(guest(now, i % 3 ? 'lxc' : 'qemu', 'pve1', vmid, name, i % 7 === 6 ? 'stopped' : 'running', 0.05 + (i % 5) * 0.04, 0.5 + (i % 4) * 1.5, 8))
      })
      return d
    },
  },

  unreachable: {
    description: 'Proxmox API not responding (relay returns 502; glasses should show stale data)',
    build() {
      throw new Error('connect ETIMEDOUT 192.168.1.10:8006')
    },
  },

  flaky: {
    description: 'Proxmox fails one request in three (tests stale/recovery handling)',
    build(now) {
      if (Math.floor(now / 15_000) % 3 === 2) throw new Error('socket hang up')
      return SCENARIOS.homelab.build(now)
    },
  },
}

// "cycle" walks through every other scenario, CYCLE_SEC each, for watching transitions.
export const CYCLE_ORDER = Object.keys(SCENARIOS).filter(n => n !== 'flaky')

export function scenarioNames(): string[] {
  return [...Object.keys(SCENARIOS), 'cycle']
}

export function resolveScenario(name: string, now: number, cycleSec = 30): { name: string; scenario: Scenario } {
  if (name === 'cycle') {
    const pick = CYCLE_ORDER[Math.floor(now / 1000 / cycleSec) % CYCLE_ORDER.length]
    return { name: pick, scenario: SCENARIOS[pick] }
  }
  const scenario = SCENARIOS[name]
  if (!scenario) throw new Error(`Unknown scenario "${name}". Try: ${scenarioNames().join(', ')}`)
  return { name, scenario }
}

// Back-compat helpers used by tests.
export const mockResources = (now = Date.now()) => SCENARIOS.homelab.build(now).resources
export const mockTasks = (now = Date.now()) => SCENARIOS.homelab.build(now).tasks
