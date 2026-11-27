import type { Summary } from '../../relay/src/types.ts'

export interface RelaySettings {
  url: string // e.g. https://pve-g2.tail1234.ts.net
  token: string
}

export async function fetchSummary(s: RelaySettings, timeoutMs = 8000): Promise<Summary> {
  if (!s.url) throw new Error('No relay URL set. Open the app on your phone to configure it.')
  const ctrl = new AbortController()
  const timer = setTimeout(() => ctrl.abort(), timeoutMs)
  try {
    const res = await fetch(new URL('/v1/summary', s.url), {
      headers: s.token ? { Authorization: `Bearer ${s.token}` } : {},
      signal: ctrl.signal,
    })
    if (res.status === 401) throw new Error('Relay rejected the token.')
    if (!res.ok) {
      const body = await res.json().catch(() => ({}))
      throw new Error(body.message ?? `Relay returned HTTP ${res.status}`)
    }
    const data = (await res.json()) as Summary
    if (data.version !== 1) throw new Error(`Unsupported summary version ${data.version}`)
    return data
  } catch (e) {
    if ((e as Error).name === 'AbortError') throw new Error('Relay timed out. Is Tailscale on?')
    if (e instanceof TypeError) throw new Error('Network error. Is Tailscale on, and is the relay whitelisted?')
    throw e
  } finally {
    clearTimeout(timer)
  }
}
