#!/usr/bin/env node
// Writes app.json (from app.template.json) and .env.local for YOUR relay.
//
// Even Hub only lets a plugin reach origins listed in app.json's network
// whitelist, with no wildcards, so every user builds their own package
// pointing at their own relay.
//
//   npm run configure -- https://pve-g2.tail1234.ts.net
//   npm run configure -- https://pve-g2.tail1234.ts.net --dev http://192.168.1.20:8787
//   npm run configure -- <url> --id com.yourname.pvestatus

import { readFileSync, writeFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import { dirname, join } from 'node:path'

const root = join(dirname(fileURLToPath(import.meta.url)), '..')
const args = process.argv.slice(2)
const flag = name => {
  const i = args.indexOf(name)
  if (i < 0) return undefined
  const [, value] = args.splice(i, 2)
  return value
}
const dev = flag('--dev')
const id = flag('--id')
const [relay] = args

function origin(raw, label) {
  let u
  try { u = new URL(raw) } catch { fail(`${label} is not a URL: ${raw}`) }
  if (u.protocol !== 'https:' && u.protocol !== 'http:') fail(`${label} must be http(s): ${raw}`)
  return u.origin
}
function fail(msg) {
  console.error(`configure: ${msg}`)
  console.error('usage: npm run configure -- <relay-url> [--dev <url>] [--id <package_id>]')
  process.exit(1)
}

if (!relay) fail('missing relay URL')
const relayOrigin = origin(relay, 'relay URL')
if (relayOrigin.startsWith('http:')) {
  console.warn('configure: warning: plain http is meant for LAN dev only. Use `tailscale serve` for HTTPS.')
}
const whitelist = [...new Set([relayOrigin, ...(dev ? [origin(dev, '--dev')] : [])])]

const manifest = JSON.parse(readFileSync(join(root, 'app.template.json'), 'utf8'))
const sdk = JSON.parse(readFileSync(join(root, 'node_modules/@evenrealities/even_hub_sdk/package.json'), 'utf8'))
if (id) {
  if (!/^[a-z][a-z0-9]*(\.[a-z][a-z0-9]*)+$/.test(id)) fail(`--id must look like com.yourname.app (lowercase, no hyphens): ${id}`)
  manifest.package_id = id
}
manifest.min_sdk_version = sdk.version
manifest.permissions = [
  {
    name: 'network',
    desc: 'Reads Proxmox status from your own relay on your Tailscale network.',
    whitelist,
  },
]
writeFileSync(join(root, 'app.json'), JSON.stringify(manifest, null, 2) + '\n')
writeFileSync(join(root, '.env.local'), `VITE_RELAY_URL=${relayOrigin}\n`)

console.log(`app.json      package_id=${manifest.package_id}  sdk>=${manifest.min_sdk_version}`)
console.log(`              network whitelist: ${whitelist.join(', ')}`)
console.log(`.env.local    VITE_RELAY_URL=${relayOrigin}`)
