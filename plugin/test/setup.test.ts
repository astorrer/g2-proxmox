import { test } from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { demoHistory, demoSummary } from '../src/demo.ts'
import { HOME, renderScreen } from '../src/render.ts'
import { INSTALL_COMMAND, normalizeUrl } from '../src/setup.ts'

test('the app shows the same install command as the README', () => {
  const readme = readFileSync(new URL('../../README.md', import.meta.url), 'utf8')
  const same = INSTALL_COMMAND.replace('--proto-default https github.com', 'https://github.com')
  assert.notEqual(same, INSTALL_COMMAND)
  assert.ok(readme.split('\n').includes(same))
})

test('relay URLs are cleaned up the way people paste them', () => {
  assert.equal(normalizeUrl(' https://pve.tail1234.ts.net/ '), 'https://pve.tail1234.ts.net')
  assert.equal(normalizeUrl('pve.tail1234.ts.net'), 'https://pve.tail1234.ts.net')
  assert.equal(normalizeUrl('pve.tail1234.ts.net:8443/'), 'https://pve.tail1234.ts.net:8443')
  assert.equal(normalizeUrl('http://127.0.0.1:8787'), 'http://127.0.0.1:8787')
  assert.equal(normalizeUrl('  '), '')
})

test('the demo has alerts and changes from the start, and keeps running', () => {
  const start = Date.parse('2026-12-17T12:00:00Z')
  const { changes } = demoHistory(start)
  assert.ok(changes.length > 0)
  const status = (at: number) => demoSummary(start, at).nodes.flatMap(n => n.guests).find(g => g.name === 'jellyfin')!.status
  assert.equal(status(start), 'running')
  assert.equal(status(start + 61_000), 'stopped')
  assert.equal(status(start + 121_000), 'running')
  const summary = demoSummary(start, start)
  assert.ok(summary.alerts.length > 0)
  const sc = renderScreen({ summary, route: HOME, now: new Date(start), changes, unseen: 1, demo: true })
  assert.match(sc.header, /^Demo /)
})
