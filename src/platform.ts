/**
 * Picks the backend transport for `window.amphix`.
 *
 * Desktop: the Electron preload has already exposed `window.amphix` over IPC.
 * Web: no preload ran, so build the same API over HTTP (requests) and
 * Server-Sent Events (push), served by `server/app.ts`.
 *
 * Import this module before anything that touches `window.amphix`.
 */
import { createAmphixApi, type Transport } from '@shared/api'

/** True when running in a plain browser against the web server. */
export const isWeb = !('amphix' in window)

const API_BASE = '/api'

class RpcError extends Error {}

async function invoke(channel: string, ...args: unknown[]): Promise<any> {
  const res = await fetch(`${API_BASE}/rpc`, {
    method: 'POST',
    credentials: 'same-origin',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ channel, args }),
  })
  if (res.status === 401) throw new RpcError('Not signed in: open the link printed by the AmphiX Forge server.')
  let body: { result?: unknown; error?: string } = {}
  try {
    body = JSON.parse(await res.text(), bytesFromJson)
  } catch {
    // Not JSON (e.g. a proxy's error page): the status below tells.
  }
  if (!res.ok || body.error !== undefined) throw new RpcError(body.error ?? `${res.status} ${res.statusText}`)
  // JSON has no `undefined`; the server sends `null` for "no value".
  return body.result ?? undefined
}

/** JSON reviver: `{"$bytes": "<base64>"}` from the server (binary fields: point clouds, robot models) -> Uint8Array. */
function bytesFromJson(_key: string, value: unknown) {
  if (!value || typeof value !== 'object' || typeof (value as { $bytes?: unknown }).$bytes !== 'string') return value
  const text = atob((value as { $bytes: string }).$bytes)
  const bytes = new Uint8Array(text.length)
  for (let i = 0; i < text.length; i++) bytes[i] = text.charCodeAt(i)
  return bytes
}

// One EventSource carries every push channel; it reconnects on its own.
let source: EventSource | undefined
const listeners = new Map<string, Set<(payload: any) => void>>()

function subscribe(channel: string, listener: (payload: any) => void) {
  source ??= new EventSource(`${API_BASE}/events`, { withCredentials: true })
  let set = listeners.get(channel)
  if (!set) {
    const created = new Set<(payload: any) => void>()
    listeners.set(channel, created)
    source.addEventListener(channel, (event) => {
      const payload = JSON.parse((event as MessageEvent<string>).data, bytesFromJson) ?? undefined
      for (const fn of created) fn(payload)
    })
    set = created
  }
  set.add(listener)
  return () => {
    set.delete(listener)
  }
}

if (isWeb) {
  const transport: Transport = { invoke, subscribe }
  window.amphix = createAmphixApi(transport)
}
