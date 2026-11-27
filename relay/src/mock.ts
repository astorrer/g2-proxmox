import type { PveResource, PveTask } from './summarize.ts'

// A fake three-node homelab so the whole stack can be built without Proxmox.
// Values drift over time so you can see the glasses refresh.

const GiB = 1024 ** 3

function wave(seed: number, base: number, swing: number, now: number) {
  const v = base + swing * Math.sin(now / 20_000 + seed)
  return Math.min(1, Math.max(0, v))
}

export function mockResources(now = Date.now()): PveResource[] {
  const up = (days: number) => Math.floor(days * 86400 + now / 1000) % (90 * 86400)
  const node = (name: string, seed: number, cpu: number, memFrac: number, maxmemGiB: number, cores: number): PveResource => ({
    id: `node/${name}`, type: 'node', node: name, status: 'online',
    cpu: wave(seed, cpu, 0.08, now), maxcpu: cores,
    mem: wave(seed + 1, memFrac, 0.03, now) * maxmemGiB * GiB, maxmem: maxmemGiB * GiB,
    uptime: up(seed * 7 + 3),
  })
  const guest = (
    type: 'qemu' | 'lxc', node: string, vmid: number, name: string, status: string,
    cpu: number, memGiB: number, maxmemGiB: number, extra: Partial<PveResource> = {},
  ): PveResource => ({
    id: `${type}/${vmid}`, type, node, vmid, name, status,
    cpu: status === 'running' ? wave(vmid, cpu, cpu / 2, now) : 0,
    maxcpu: type === 'qemu' ? 4 : 2,
    mem: status === 'running' ? memGiB * GiB : 0, maxmem: maxmemGiB * GiB,
    uptime: status === 'running' ? up(vmid % 30) : 0,
    template: 0,
    ...extra,
  })
  const storage = (node: string, name: string, usedFrac: number, sizeGiB: number): PveResource => ({
    id: `storage/${node}/${name}`, type: 'storage', node, storage: name, status: 'available',
    disk: usedFrac * sizeGiB * GiB, maxdisk: sizeGiB * GiB,
  })

  return [
    node('pve1', 1, 0.31, 0.64, 64, 16),
    node('pve2', 2, 0.12, 0.41, 32, 8),
    node('pve3', 3, 0.05, 0.22, 32, 8),

    guest('qemu', 'pve1', 100, 'truenas', 'running', 0.08, 15.6, 16),
    guest('lxc', 'pve1', 101, 'jellyfin', 'running', 0.2, 1.9, 4),
    guest('lxc', 'pve1', 102, 'immich', 'running', 0.12, 3.1, 6),
    guest('qemu', 'pve1', 103, 'win11', 'stopped', 0, 0, 8),
    guest('lxc', 'pve2', 200, 'adguard', 'running', 0.01, 0.2, 0.5),
    guest('lxc', 'pve2', 201, 'home-assistant', 'running', 0.04, 1.4, 2),
    guest('qemu', 'pve2', 202, 'k3s-node1', 'running', 0.15, 5.2, 8, { lock: 'backup' }),
    guest('lxc', 'pve3', 300, 'tailscale-exit', 'running', 0.01, 0.1, 0.5),
    guest('qemu', 'pve3', 301, 'k3s-node2', 'running', 0.1, 4.4, 8),
    guest('qemu', 'pve3', 9000, 'debian-tmpl', 'stopped', 0, 0, 2, { template: 1 }),

    storage('pve1', 'local-zfs', 0.91, 900),
    storage('pve2', 'local-lvm', 0.38, 400),
    storage('pve3', 'local-lvm', 0.52, 400),
  ]
}

export function mockTasks(now = Date.now()): PveTask[] {
  const t = Math.floor(now / 1000)
  return [
    { upid: 'UPID:pve2:1', node: 'pve2', type: 'vzdump', id: '201', status: 'job errors', starttime: t - 3 * 3600, endtime: t - 3 * 3600 + 90 },
    { upid: 'UPID:pve1:2', node: 'pve1', type: 'vzdump', id: '101', status: 'OK', starttime: t - 3 * 3600, endtime: t - 3 * 3600 + 60 },
  ]
}
