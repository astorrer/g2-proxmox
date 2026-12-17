// Demo mode: the app running on made-up data, for anyone without a relay yet.
// It uses the mock relay's scenarios and the real summary code, entirely on the
// phone. Nothing is fetched and nothing is saved.

import { SCENARIOS } from '../../relay/src/mock.ts'
import { summarize } from '../../relay/src/summarize.ts'
import type { Summary } from '../../relay/src/types.ts'
import { diff, record, snapshot, type Change, type Snapshot } from './changes.ts'

const STEP_MS = 60_000
// A container crashes after a minute and recovers a minute later, so the
// Alerts and Changes pages have something to show.
const STORY = ['homelab', 'guest-crash']

function build(scenario: string, now: number): Summary {
  const { resources, tasks } = SCENARIOS[scenario].build(now)
  return summarize(resources, tasks, { now: new Date(now), source: 'mock' })
}

export function demoSummary(startedAt: number, now: number): Summary {
  const step = Math.floor(Math.max(0, now - startedAt) / STEP_MS)
  return build(STORY[step % STORY.length], now)
}

// What "changed while you were away" when the demo opens.
export function demoHistory(now: number): { snap: Snapshot; changes: Change[] } {
  const snap = snapshot(demoSummary(now, now))
  const changes = diff(snapshot(build('healthy', now)), snap)
  return { snap, changes: record([], changes, now - 20 * 60_000, true) }
}
