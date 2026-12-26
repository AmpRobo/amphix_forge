/**
 * AmphiX Forge web server: serves the React UI to a browser and exposes the same
 * backend the desktop app uses.
 *
 *   POST /api/rpc     {channel, args}  ->  {result} | {error}
 *   GET  /api/events  Server-Sent Events, one `event:` per push channel
 *
 * Every request needs the access token: open `/?token=<token>` once and the
 * server swaps it for an HttpOnly cookie.
 *
 * SECURITY: a signed-in browser can run provision scripts (arbitrary bash) and
 * browse the server's filesystem as the user running this server. Keep the
 * default `127.0.0.1` binding unless the network is trusted, and use TLS when
 * exposing it.
 */
import crypto from 'node:crypto'
import fs from 'node:fs'
import fsp from 'node:fs/promises'
import http from 'node:http'
import https from 'node:https'
import os from 'node:os'
import path from 'node:path'
import { parseArgs } from 'node:util'
import pkg from '../package.json' with { type: 'json' }
import { IpcChannel, type AppInfo, type UpdateCheckResult } from '../shared/ipc'
import { addEventSink } from '../backend/events'
import { createCoreHandlers, defaultDataDir, shutdownBackend, type HandlerTable } from '../backend/handlers'
import { createLogger } from '../backend/logger'

const log = createLogger('web')

const COOKIE = 'amphix_token'
const COOKIE_MAX_AGE_S = 30 * 24 * 3600
const MAX_BODY_BYTES = 1024 * 1024
/** Drop an SSE client that has fallen this far behind instead of buffering forever. */
const MAX_SSE_BACKLOG_BYTES = 4 * 1024 * 1024
/** A client this far behind misses camera images: on a slow link they would only get older. */
const MAX_SSE_IMAGE_BACKLOG_BYTES = 64 * 1024
const SSE_HEARTBEAT_MS = 20_000

export interface ServerOptions {
  host: string
  port: number
  dataDir: string
  /** Access token; `undefined` = read or create `<dataDir>/web-token`. */
  token?: string
  /** TLS certificate + key (PEM paths). Both or neither. */
  cert?: string
  key?: string
  /** Built renderer to serve (`dist-web/`). Ignored when `dev` is set. */
  staticDir?: string
  /** Dev only: Vite's middleware, which serves the UI with HMR. */
  dev?: (req: http.IncomingMessage, res: http.ServerResponse, next: () => void) => void
}

const HELP = `Usage: amphix-forge-web [options]

  --host <addr>      Interface to listen on (default 127.0.0.1; env AMPHIX_WEB_HOST)
  --port <n>         Port (default 5180; env AMPHIX_WEB_PORT)
  --data-dir <dir>   Per-user data folder (default: same as the desktop app; env AMPHIX_DATA_DIR)
  --token <token>    Access token (default: <data-dir>/web-token, created on first run; env AMPHIX_WEB_TOKEN)
  --cert <file>      TLS certificate (PEM; env AMPHIX_WEB_CERT)
  --key <file>       TLS private key (PEM; env AMPHIX_WEB_KEY)
  -h, --help         Show this help
`

/** Parse CLI flags, falling back to environment variables. Exits on `--help` or bad input. */
export function parseOptions(argv: string[], env = process.env): ServerOptions {
  const { values } = parseArgs({
    args: argv,
    options: {
      host: { type: 'string' },
      port: { type: 'string' },
      'data-dir': { type: 'string' },
      token: { type: 'string' },
      cert: { type: 'string' },
      key: { type: 'string' },
      help: { type: 'boolean', short: 'h' },
    },
  })
  if (values.help) {
    process.stdout.write(HELP)
    process.exit(0)
  }
  const port = Number(values.port ?? env.AMPHIX_WEB_PORT ?? 5180)
  if (!Number.isInteger(port) || port < 0 || port > 65535) throw new Error(`Invalid port: ${values.port}`)
  const cert = values.cert ?? env.AMPHIX_WEB_CERT
  const key = values.key ?? env.AMPHIX_WEB_KEY
  if (!!cert !== !!key) throw new Error('--cert and --key must be given together')
  return {
    host: values.host ?? env.AMPHIX_WEB_HOST ?? '127.0.0.1',
    port,
    dataDir: path.resolve(values['data-dir'] ?? env.AMPHIX_DATA_DIR ?? defaultDataDir()),
    token: values.token ?? env.AMPHIX_WEB_TOKEN,
    cert,
    key,
  }
}

/** Read `<dataDir>/web-token`, creating it (owner-only) on first run. */
async function loadOrCreateToken(dataDir: string): Promise<string> {
  const file = path.join(dataDir, 'web-token')
  try {
    const existing = (await fsp.readFile(file, 'utf8')).trim()
    if (existing) return existing
  } catch {
    // first run
  }
  await fsp.mkdir(dataDir, { recursive: true })
  const token = crypto.randomBytes(24).toString('base64url')
  await fsp.writeFile(file, `${token}\n`, { mode: 0o600 })
  return token
}

function webHandlers(opts: ServerOptions): HandlerTable {
  const appInfo = (): AppInfo => ({
    name: pkg.productName,
    version: pkg.version,
    runtime: 'web',
    isPackaged: !opts.dev,
    platform: process.platform,
    arch: process.arch,
    versions: { node: process.versions.node, v8: process.versions.v8 },
    userDataPath: opts.dataDir,
  })
  return {
    ...createCoreHandlers({ appInfo, dataDir: opts.dataDir }),
    // Desktop-only features: answer harmlessly so a stray call cannot hang the UI.
    [IpcChannel.ProvisionChooseDir]: () => undefined,
    [IpcChannel.ProvisionOpenDir]: () => undefined,
    [IpcChannel.UpdateCheck]: (): UpdateCheckResult => ({
      ok: false,
      message: 'Updates are not available in the web version: update the server instead.',
    }),
    [IpcChannel.UpdateDownload]: () => undefined,
    [IpcChannel.UpdateCancel]: () => undefined,
    [IpcChannel.UpdateInstall]: () => undefined,
  }
}

// ---------------------------------------------------------------- helpers

function sameToken(a: string | undefined, b: string): boolean {
  if (!a) return false
  const x = Buffer.from(a)
  const y = Buffer.from(b)
  return x.length === y.length && crypto.timingSafeEqual(x, y)
}

function readCookie(req: http.IncomingMessage, name: string): string | undefined {
  for (const part of (req.headers.cookie ?? '').split(';')) {
    const eq = part.indexOf('=')
    if (eq > 0 && part.slice(0, eq).trim() === name) return decodeURIComponent(part.slice(eq + 1).trim())
  }
  return undefined
}

function sendJson(res: http.ServerResponse, status: number, body: unknown) {
  const data = JSON.stringify(body, bytesToJson)
  res.writeHead(status, { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store' })
  res.end(data)
}

/** Tab icons, served without sign-in so the sign-in page shows the logo too. */
const PUBLIC_ICONS = new Set(['/logo.svg', '/logo.png', '/favicon.ico'])

const SIGN_IN_PAGE = `<!doctype html><meta charset="utf-8"><title>AmphiX Forge</title>
<link rel="icon" type="image/svg+xml" href="/logo.svg">
<body style="font:14px system-ui;background:#0b0f14;color:#c9d1db;display:grid;place-items:center;height:100vh;margin:0">
<div style="max-width:32rem;text-align:center"><h1 style="font-size:18px;color:#f59e0b;letter-spacing:.2em">AMPHIX FORGE</h1>
<p>Open the link printed by the AmphiX Forge server. It ends in <code>?token=…</code>.</p>
<p style="color:#8b98a9">The token is also stored in <code>web-token</code> inside the server's data folder.</p></div></body>`

async function readBody(req: http.IncomingMessage): Promise<string> {
  const chunks: Buffer[] = []
  let size = 0
  for await (const chunk of req as AsyncIterable<Buffer>) {
    size += chunk.length
    if (size > MAX_BODY_BYTES) throw Object.assign(new Error('Request body too large'), { status: 413 })
    chunks.push(chunk)
  }
  return Buffer.concat(chunks).toString('utf8')
}

const MIME: Record<string, string> = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.mjs': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.ico': 'image/x-icon',
  '.woff2': 'font/woff2',
  '.map': 'application/json; charset=utf-8',
}

/** Serve a file from `root`, falling back to `index.html` for client-side routes. */
async function serveStatic(root: string, pathname: string, res: http.ServerResponse) {
  const rel = path.normalize(decodeURIComponent(pathname)).replace(/^([/\\])+/, '')
  let file = path.join(root, rel)
  if (file !== root && !file.startsWith(root + path.sep)) {
    res.writeHead(403).end()
    return
  }
  let stat = await fsp.stat(file).catch(() => undefined)
  if (!stat?.isFile()) {
    file = path.join(root, 'index.html')
    stat = await fsp.stat(file).catch(() => undefined)
    if (!stat) {
      res.writeHead(500, { 'Content-Type': 'text/plain' }).end('UI not built: run `npm run build:web`.')
      return
    }
  }
  const isAsset = rel.startsWith('assets/')
  res.writeHead(200, {
    'Content-Type': MIME[path.extname(file)] ?? 'application/octet-stream',
    'Content-Length': stat.size,
    // Vite fingerprints everything under assets/; index.html must always be fresh.
    'Cache-Control': isAsset ? 'public, max-age=31536000, immutable' : 'no-cache',
  })
  fs.createReadStream(file).pipe(res)
}

// ---------------------------------------------------------------- server

/**
 * JSON replacer: replies and SSE carry text, so binary fields (point clouds, robot models) travel as
 * `{"$bytes": "<base64>"}`; `src/platform.ts` turns them back into a `Uint8Array`.
 */
function bytesToJson(this: unknown, key: string, value: unknown) {
  // `this[key]` is the value before `toJSON`, which turns a Buffer into `{type, data: [...]}`.
  const raw = (this as Record<string, unknown>)[key]
  if (raw instanceof Uint8Array) return { $bytes: Buffer.from(raw.buffer, raw.byteOffset, raw.byteLength).toString('base64') }
  return value
}

export async function startServer(opts: ServerOptions): Promise<http.Server> {
  const token = opts.token || (await loadOrCreateToken(opts.dataDir))
  const secure = !!(opts.cert && opts.key)
  const handlers = webHandlers(opts)
  const staticDir = opts.staticDir && path.resolve(opts.staticDir)

  // ---- SSE fan-out
  const clients = new Set<http.ServerResponse>()
  addEventSink((channel, payload) => {
    if (clients.size === 0) return
    const frame = `event: ${channel}\ndata: ${JSON.stringify(payload ?? null, bytesToJson)}\n\n`
    for (const res of clients) {
      if (res.writableLength > MAX_SSE_BACKLOG_BYTES) {
        log.warn('Dropping a slow event-stream client')
        clients.delete(res)
        res.destroy()
      } else if (channel !== IpcChannel.ImageFrame || res.writableLength <= MAX_SSE_IMAGE_BACKLOG_BYTES) {
        res.write(frame)
      }
    }
  })
  setInterval(() => {
    for (const res of clients) res.write(': ping\n\n')
  }, SSE_HEARTBEAT_MS).unref()

  function openEventStream(req: http.IncomingMessage, res: http.ServerResponse) {
    res.writeHead(200, {
      'Content-Type': 'text/event-stream; charset=utf-8',
      'Cache-Control': 'no-store',
      Connection: 'keep-alive',
      'X-Accel-Buffering': 'no',
    })
    res.write('retry: 2000\n\n')
    clients.add(res)
    req.on('close', () => clients.delete(res))
  }

  async function handleRpc(req: http.IncomingMessage, res: http.ServerResponse) {
    // A JSON content type cannot be sent cross-site without a CORS preflight,
    // which this server never approves; together with the SameSite cookie this blocks CSRF.
    if (!req.headers['content-type']?.startsWith('application/json')) {
      sendJson(res, 415, { error: 'Expected application/json' })
      return
    }
    let channel: unknown
    let args: unknown
    try {
      ;({ channel, args } = JSON.parse(await readBody(req)) as { channel?: unknown; args?: unknown })
    } catch (err) {
      sendJson(res, (err as { status?: number }).status ?? 400, { error: (err as Error).message })
      return
    }
    const handler = typeof channel === 'string' && Object.hasOwn(handlers, channel) ? handlers[channel] : undefined
    if (!handler) {
      sendJson(res, 404, { error: `Unknown channel: ${String(channel)}` })
      return
    }
    if (args !== undefined && !Array.isArray(args)) {
      sendJson(res, 400, { error: '`args` must be an array' })
      return
    }
    try {
      // `undefined` (e.g. a cancelled picker) has no JSON form; the client maps `null` back.
      sendJson(res, 200, { result: (await handler(...(args ?? []))) ?? null })
    } catch (err) {
      log.warn(`${channel} failed: ${(err as Error).message}`)
      sendJson(res, 500, { error: (err as Error).message })
    }
  }

  async function handle(req: http.IncomingMessage, res: http.ServerResponse) {
    const url = new URL(req.url ?? '/', 'http://localhost')

    // ---- sign-in: trade ?token= for a cookie, then drop it from the address bar
    const offered = url.searchParams.get('token')
    if (offered !== null) {
      if (!sameToken(offered, token)) {
        res.writeHead(401, { 'Content-Type': 'text/html; charset=utf-8' }).end(SIGN_IN_PAGE)
        return
      }
      url.searchParams.delete('token')
      const cookie = [
        `${COOKIE}=${encodeURIComponent(token)}`,
        'Path=/',
        'HttpOnly',
        'SameSite=Strict',
        `Max-Age=${COOKIE_MAX_AGE_S}`,
        ...(secure ? ['Secure'] : []),
      ].join('; ')
      res.writeHead(303, { 'Set-Cookie': cookie, Location: url.pathname + url.search }).end()
      return
    }

    const isApi = url.pathname.startsWith('/api/')
    const isPublicIcon = PUBLIC_ICONS.has(url.pathname) && (req.method === 'GET' || req.method === 'HEAD')
    if (!isPublicIcon && !sameToken(readCookie(req, COOKIE), token)) {
      if (isApi) sendJson(res, 401, { error: 'Not signed in' })
      else res.writeHead(401, { 'Content-Type': 'text/html; charset=utf-8' }).end(SIGN_IN_PAGE)
      return
    }

    if (isApi) {
      const origin = req.headers.origin
      if (origin && new URL(origin).host !== req.headers.host) {
        sendJson(res, 403, { error: 'Cross-origin request refused' })
        return
      }
      if (url.pathname === '/api/rpc' && req.method === 'POST') return handleRpc(req, res)
      if (url.pathname === '/api/events' && req.method === 'GET') return openEventStream(req, res)
      sendJson(res, 404, { error: 'Not found' })
      return
    }

    if (opts.dev) {
      opts.dev(req, res, () => res.writeHead(404).end())
      return
    }
    if (!staticDir) {
      res.writeHead(404).end()
      return
    }
    if (req.method !== 'GET' && req.method !== 'HEAD') {
      res.writeHead(405).end()
      return
    }
    await serveStatic(staticDir, url.pathname, res)
  }

  const listener: http.RequestListener = (req, res) => {
    handle(req, res).catch((err) => {
      log.error(`${req.method} ${req.url}: ${(err as Error).message}`)
      if (!res.headersSent) res.writeHead(500)
      res.end()
    })
  }
  const server = secure
    ? https.createServer({ cert: await fsp.readFile(opts.cert!), key: await fsp.readFile(opts.key!) }, listener)
    : http.createServer(listener)

  await new Promise<void>((resolve, reject) => {
    server.once('error', reject)
    server.listen(opts.port, opts.host, () => resolve())
  })

  const { port } = server.address() as { port: number }
  const scheme = secure ? 'https' : 'http'
  const shownHost = opts.host === '0.0.0.0' || opts.host === '::' ? os.hostname() : opts.host
  const hostPart = shownHost.includes(':') ? `[${shownHost}]` : shownHost
  log.info(`AmphiX Forge ${pkg.version} web server on ${scheme}://${hostPart}:${port} (data: ${opts.dataDir})`)
  if (opts.host !== '127.0.0.1' && opts.host !== 'localhost' && opts.host !== '::1') {
    log.warn(
      `Listening on ${opts.host}: anyone with the token can run provision scripts on this machine.` +
        (secure ? '' : ' Traffic is unencrypted; pass --cert/--key for TLS.'),
    )
  }
  // Printed straight to stdout (not the log ring, which the UI can read).
  console.log(`\n  Open: ${scheme}://${hostPart}:${port}/?token=${encodeURIComponent(token)}\n`)

  let closing = false
  const shutdown = async () => {
    if (closing) return
    closing = true
    log.info('Shutting down')
    for (const res of clients) res.end()
    server.close()
    await shutdownBackend()
    process.exit(0)
  }
  process.once('SIGINT', shutdown)
  process.once('SIGTERM', shutdown)

  return server
}
