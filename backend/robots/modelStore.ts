import { createHash, randomUUID } from 'node:crypto'
import fsp from 'node:fs/promises'
import path from 'node:path'
import { promisify } from 'node:util'
import zlib from 'node:zlib'
import type { RobotModel } from '../../shared/ipc'
import type { ModelBlob, ModelManifest } from './bridgeProtocol'

const gunzip = promisify(zlib.gunzip)

/** Least recently used files go once the cache is larger than this. */
const MAX_CACHE_BYTES = 512 * 1024 * 1024

/**
 * Robot 3D models on disk: one gzip file per distinct content, named by the SHA-256 of what is
 * inside. A model is downloaded once and then shared by restarts, reconnects and every robot of
 * the same build.
 */
export class ModelStore {
  constructor(
    private readonly dir: string,
    private readonly maxBytes = MAX_CACHE_BYTES,
  ) {}

  /** Make every blob of `manifest` available, getting missing ones with `fetch`. Resolves with the bytes downloaded. */
  async sync(manifest: ModelManifest, fetch: (blob: ModelBlob) => Promise<Uint8Array>): Promise<number> {
    await fsp.mkdir(this.dir, { recursive: true })
    let downloaded = 0
    // One after the other: a model is mostly one or two large meshes, and this bounds the memory used.
    for (const blob of manifest.blobs) {
      if (await this.touch(blob)) continue
      const data = await fetch(blob)
      await verifyBlob(blob, data)
      // Renamed into place, so a file that exists is always a whole, verified one.
      const temporary = path.join(this.dir, `${blob.sha256}.${randomUUID()}.tmp`)
      await fsp.writeFile(temporary, data)
      await fsp.rename(temporary, this.file(blob.sha256))
      downloaded += data.byteLength
    }
    if (downloaded > 0) await this.prune(new Set(manifest.blobs.map((b) => `${b.sha256}.gz`)))
    return downloaded
  }

  /** The model for the UI. Its blobs must have been synced. */
  async load(manifest: ModelManifest): Promise<RobotModel> {
    const [urdf, ...files] = await Promise.all([
      fsp.readFile(this.file(manifest.urdf)).then((data) => gunzip(data)),
      // Plain Uint8Arrays of their own, see `decodeCloud`. Still compressed: a fifth of the size on the way to the UI.
      ...manifest.files.map(async ({ uri, sha256 }) => ({ uri, gzip: new Uint8Array(await fsp.readFile(this.file(sha256))) })),
    ])
    return { rev: manifest.rev, frame: manifest.frame, urdf: urdf.toString('utf8'), files }
  }

  /** `sha256` has been checked to be 64 hex digits (`parseModelManifest`), so this stays inside `dir`. */
  private file(sha256: string) {
    return path.join(this.dir, `${sha256}.gz`)
  }

  /** True when the blob is cached; marks it as recently used. */
  private async touch(blob: ModelBlob): Promise<boolean> {
    const file = this.file(blob.sha256)
    try {
      if ((await fsp.stat(file)).size === 0) return false
      const now = new Date()
      await fsp.utimes(file, now, now)
      return true
    } catch {
      return false
    }
  }

  private async prune(keep: Set<string>) {
    const files = []
    for (const name of await fsp.readdir(this.dir)) {
      if (!/^[0-9a-f]{64}\.gz$/.test(name)) continue
      const stat = await fsp.stat(path.join(this.dir, name)).catch(() => undefined)
      if (stat) files.push({ name, size: stat.size, used: stat.mtimeMs })
    }
    let total = files.reduce((sum, f) => sum + f.size, 0)
    for (const { name, size } of files.sort((a, b) => a.used - b.used)) {
      if (total <= this.maxBytes) return
      if (keep.has(name)) continue
      await fsp.rm(path.join(this.dir, name), { force: true })
      total -= size
    }
  }
}

/** Throws unless `data` is the gzip of exactly the content `blob` names. */
async function verifyBlob(blob: ModelBlob, data: Uint8Array) {
  const name = blob.sha256.slice(0, 12)
  // `maxOutputLength`: never unpack more than announced.
  const content = await gunzip(data, { maxOutputLength: Math.max(1, blob.size) }).catch((err: Error) => {
    throw new Error(`Model file ${name} is damaged: ${err.message}`)
  })
  if (content.byteLength !== blob.size || createHash('sha256').update(content).digest('hex') !== blob.sha256) {
    throw new Error(`Model file ${name} does not match its checksum`)
  }
}
