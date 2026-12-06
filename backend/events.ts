/**
 * Push-event fan-out for the backend core.
 *
 * Backend modules call `broadcast()` without knowing who is listening. Each host
 * registers a sink: the desktop app forwards to its BrowserWindows over IPC, the
 * web server forwards to connected browsers over Server-Sent Events.
 */

export type EventSink = (channel: string, payload: unknown) => void

const sinks = new Set<EventSink>()

/** Register a sink; returns a function that removes it. */
export function addEventSink(sink: EventSink): () => void {
  sinks.add(sink)
  return () => {
    sinks.delete(sink)
  }
}

export function broadcast(channel: string, payload?: unknown) {
  for (const sink of sinks) {
    try {
      sink(channel, payload)
    } catch (err) {
      // A broken sink (e.g. a closed connection) must not stop the others.
      console.error(`event sink failed on ${channel}:`, err)
    }
  }
}
