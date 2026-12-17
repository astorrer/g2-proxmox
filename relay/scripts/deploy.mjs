#!/usr/bin/env node
// Deploys the committed relay to a server over SSH and checks it works.
//
//   npm run deploy                      deploy HEAD
//   npm run deploy -- --rollback        go back to the previous deploy
//   npm run deploy -- --status          show what's deployed
//
// The target comes from --host user@machine, or DEPLOY_HOST in relay/.env.
// Only committed files are sent (git archive of HEAD), so the server always
// runs a known commit. The server needs nothing but SSH; the code goes to
// /opt/rackglance, the previous version is kept at /opt/rackglance.prev, and
// relay/deploy/install.sh installs and restarts the service. If the new
// version fails its checks, the previous one is restored.

import { execFileSync, spawn } from 'node:child_process'
import { existsSync, readFileSync } from 'node:fs'

const args = process.argv.slice(2)
const flag = name => args.includes(name)
const option = name => {
  const i = args.indexOf(name)
  return i >= 0 ? args[i + 1] : undefined
}
const fail = msg => {
  console.error(`deploy: ${msg}`)
  process.exit(1)
}
const git = (...a) => execFileSync('git', a, { encoding: 'utf8' }).trim()

const envHost = existsSync('.env') ? /^DEPLOY_HOST=(.+)$/m.exec(readFileSync('.env', 'utf8'))?.[1]?.trim() : undefined
const host = option('--host') ?? process.env.DEPLOY_HOST ?? envHost
if (!host) fail('no target. Use --host root@your-pve, or set DEPLOY_HOST in relay/.env')
if (!/^[\w.@-]+$/.test(host)) fail(`odd host: ${host}`)

const R = '/opt/rackglance'
// Runs a shell script on the server, optionally feeding it stdin from a process.
function remote(script, input) {
  return new Promise((resolve, reject) => {
    const ssh = spawn('ssh', ['-o', 'BatchMode=yes', host, script], { stdio: [input ? 'pipe' : 'ignore', 'inherit', 'inherit'] })
    if (input) input.stdout.pipe(ssh.stdin)
    ssh.on('error', reject)
    ssh.on('close', code => (code === 0 ? resolve() : reject(new Error(`ssh exited ${code}`))))
  })
}

// Health and a real summary read, run on the server.
const CHECK = `
  T=$(sed -n 's/^RELAY_TOKEN=//p' /etc/rackglance-relay.env | tail -n 1)
  P=$(sed -n 's/^PORT=//p' /etc/rackglance-relay.env | tail -n 1); P=\${P:-8787}
  curl -fsS -m 5 http://127.0.0.1:$P/health >/dev/null || { echo "check: /health failed"; exit 1; }
  curl -fsS -m 15 -H "Authorization: Bearer $T" http://127.0.0.1:$P/v1/summary |
    node -e 'const s = JSON.parse(require("fs").readFileSync(0, "utf8"));
      console.log("check: OK, " + s.totals.nodesOnline + "/" + s.totals.nodes + " nodes, " +
        s.totals.guestsRunning + "/" + s.totals.guests + " guests running, " + s.alerts.length + " alerts")' ||
    { echo "check: /v1/summary failed"; exit 1; }
`
// What's in a deploy directory: its REVISION, "unknown" if it predates them, or "none".
const rev = dir => `$( [ -d ${dir} ] && { cat ${dir}/REVISION 2>/dev/null || echo unknown; } || echo none)`
const REVISION = `cat ${R}/REVISION 2>/dev/null || echo unknown`

if (flag('--status')) {
  await remote(`set -e; echo "deployed: $(${REVISION})"; echo "previous: ${rev(`${R}.prev`)}"; ${CHECK}`)
  process.exit(0)
}

if (flag('--rollback')) {
  console.log(`Rolling back on ${host}`)
  await remote(`set -e
    [ -d ${R}.prev ] || { echo "No previous version to roll back to."; exit 1; }
    rm -rf ${R}.next; mv ${R} ${R}.next; mv ${R}.prev ${R}; mv ${R}.next ${R}.prev
    sh ${R}/relay/deploy/install.sh
    ${CHECK}
    echo "Now running $(${REVISION}); ${rev(`${R}.prev`)} kept as previous"`)
  process.exit(0)
}

if (git('status', '--porcelain') && !flag('--dirty')) {
  fail('uncommitted changes. Commit first (only committed code is deployed), or pass --dirty to deploy HEAD anyway.')
}
const sha = git('rev-parse', '--short', 'HEAD')
const subject = git('log', '-1', '--format=%s')
console.log(`Deploying ${sha} "${subject}" to ${host}`)

const archive = spawn('git', ['-C', '..', 'archive', '--format=tar', 'HEAD', 'relay', 'LICENSE', 'README.md'], {
  stdio: ['ignore', 'pipe', 'inherit'],
})
try {
  await remote(`set -e
    command -v pveversion >/dev/null && echo "server: $(pveversion)" || true
    [ -f /etc/rackglance-relay.env ] || { echo "No /etc/rackglance-relay.env on the server. Run install.sh there once first (see README)."; cat >/dev/null; exit 1; }
    rm -rf ${R}.new; mkdir -p ${R}.new
    tar -x -C ${R}.new --no-same-owner
    echo "${sha} ${subject.replace(/[^\w .,:()-]/g, '')}" > ${R}.new/REVISION
    echo "replacing: $(${REVISION})"
    if [ -d ${R} ]; then rm -rf ${R}.prev; mv ${R} ${R}.prev; fi
    mv ${R}.new ${R}
    if sh ${R}/relay/deploy/install.sh && (${CHECK}); then
      echo "deployed: $(${REVISION})"
    else
      echo "New version failed its checks; restoring the previous one."
      if [ -d ${R}.prev ]; then
        rm -rf ${R}.failed; mv ${R} ${R}.failed; mv ${R}.prev ${R}
        sh ${R}/relay/deploy/install.sh && (${CHECK}) || true
        echo "Restored $(${REVISION}). The failed version is in ${R}.failed."
      fi
      exit 1
    fi`, archive)
} catch (e) {
  fail(e.message)
}
