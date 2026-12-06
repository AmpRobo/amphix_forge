import fs from 'node:fs/promises'
import path from 'node:path'

/**
 * Download a file or folder from a GitHub repository at a given branch / tag /
 * commit, without needing git installed.
 *
 * One API call resolves the ref to a commit, one lists the whole tree, then
 * every file is fetched from raw.githubusercontent.com (not API rate-limited).
 * Kept free of Electron imports so it can be unit-tested.
 */

const API = 'https://api.github.com'
const RAW = 'https://raw.githubusercontent.com'
const CONCURRENCY = 6

export interface GitHubSource {
  owner: string
  repo: string
  /** Branch, tag or commit; empty means the repository's default branch. */
  ref: string
  /** Path inside the repository, without leading/trailing slashes; empty = repo root. */
  path: string
}

export interface GitHubDownloadOptions {
  /** Token for private repositories / higher rate limits. Never persisted. */
  token?: string
  fetch?: typeof fetch
  onProgress?: (message: string) => void
}

export interface GitHubDownloadSummary {
  commit: string
  files: string[]
}

function trimSlashes(s: string) {
  return s.trim().replace(/^\/+|\/+$/g, '')
}

/**
 * Accepts `owner/repo`, `https://github.com/owner/repo(.git)`, `git@github.com:owner/repo.git`
 * and the `/tree/<ref>/<path>` or `/blob/<ref>/<path>` URLs you get from the GitHub UI.
 *
 * Explicit `ref` / `path` arguments win over what the URL carries. When the URL
 * contains `/tree/...` and no explicit ref is given, the first segment after
 * `tree` is taken as the ref (branches containing `/` must be given explicitly).
 */
export function parseGitHubSource(url: string, ref = '', repoPath = ''): GitHubSource {
  let rest = url.trim()
  if (!rest) throw new Error('Enter a GitHub repository URL')

  rest = rest
    .replace(/^git@github\.com:/i, '')
    .replace(/^(https?:\/\/)?(www\.)?github\.com\//i, '')
    .replace(/[?#].*$/, '')
  if (/^[a-z]+:\/\//i.test(rest)) throw new Error(`Not a github.com URL: ${url}`)

  const parts = trimSlashes(rest).split('/').filter(Boolean)
  if (parts.length < 2) throw new Error(`Expected owner/repo in: ${url}`)
  const owner = parts[0]
  const repo = parts[1].replace(/\.git$/i, '')
  const valid = /^[A-Za-z0-9_.-]+$/
  if (!valid.test(owner) || !valid.test(repo)) throw new Error(`Invalid repository: ${owner}/${repo}`)

  let urlRef = ''
  let urlPath = ''
  if (parts.length > 2) {
    if ((parts[2] === 'tree' || parts[2] === 'blob') && parts.length > 3) {
      urlRef = parts[3]
      urlPath = parts.slice(4).join('/')
    } else {
      throw new Error(`Unrecognised GitHub URL: ${url}`)
    }
  }

  const finalPath = trimSlashes(repoPath) || urlPath
  if (finalPath.split('/').some((seg) => seg === '..' || seg === '.')) throw new Error(`Invalid path: ${finalPath}`)

  return { owner, repo, ref: ref.trim() || urlRef, path: finalPath }
}

function headers(token?: string, accept = 'application/vnd.github+json'): Record<string, string> {
  const h: Record<string, string> = { Accept: accept, 'User-Agent': 'amphix-forge' }
  if (token) h.Authorization = `Bearer ${token}`
  return h
}

async function apiError(res: Response, what: string) {
  let detail = ''
  try {
    detail = ((await res.json()) as { message?: string }).message ?? ''
  } catch {
    // body was not JSON
  }
  if (res.status === 404) return new Error(`${what} not found (private repositories need a token)`)
  if (res.status === 403 && res.headers.get('x-ratelimit-remaining') === '0') {
    return new Error('GitHub API rate limit reached; try again later or provide a token')
  }
  return new Error(`${what}: HTTP ${res.status}${detail ? ` – ${detail}` : ''}`)
}

const encodePath = (p: string) => p.split('/').map(encodeURIComponent).join('/')

interface TreeEntry {
  path: string
  type: 'blob' | 'tree' | 'commit'
  mode: string
}

/**
 * Download `source` into `destDir`. With a path, a folder's contents land
 * directly in `destDir` (keeping their sub-structure) and a single file lands
 * as `destDir/<basename>`. Without a path the whole repository goes into
 * `destDir/<repo>/`, so its files do not spill into `destDir` itself.
 * Existing files are overwritten.
 */
export async function downloadFromGitHub(
  source: GitHubSource,
  destDir: string,
  opts: GitHubDownloadOptions = {},
): Promise<GitHubDownloadSummary> {
  const doFetch = opts.fetch ?? fetch
  const progress = opts.onProgress ?? (() => {})
  const { owner, repo, token } = { ...source, token: opts.token?.trim() }
  const ref = source.ref || 'HEAD'
  const label = `${owner}/${repo}@${source.ref || 'default branch'}`

  // 1. ref -> commit sha, so every file comes from the same snapshot.
  progress(`Resolving ${label}…`)
  const commitRes = await doFetch(`${API}/repos/${owner}/${repo}/commits/${encodeURIComponent(ref)}`, {
    headers: headers(token, 'application/vnd.github.sha'),
  })
  if (!commitRes.ok) throw await apiError(commitRes, `Repository or ref ${label}`)
  const commit = (await commitRes.text()).trim()
  if (!/^[0-9a-f]{40,64}$/i.test(commit)) throw new Error(`Unexpected commit id from GitHub: ${commit.slice(0, 80)}`)

  // 2. full tree listing.
  const treeRes = await doFetch(`${API}/repos/${owner}/${repo}/git/trees/${commit}?recursive=1`, {
    headers: headers(token),
  })
  if (!treeRes.ok) throw await apiError(treeRes, 'Repository tree')
  const tree = (await treeRes.json()) as { tree: TreeEntry[]; truncated?: boolean }
  if (tree.truncated) progress('Warning: repository tree is very large and was truncated by GitHub; some files may be missing.')

  // 3. pick what lives under the requested path.
  const prefix = source.path
  let wanted: { remote: string; local: string; executable: boolean }[]
  const exact = prefix ? tree.tree.find((e) => e.path === prefix) : undefined
  if (exact?.type === 'blob') {
    wanted = [{ remote: exact.path, local: path.posix.basename(exact.path), executable: exact.mode === '100755' }]
  } else {
    if (prefix && !exact) throw new Error(`Path "${prefix}" does not exist in ${label}`)
    const base = prefix ? `${prefix}/` : ''
    // Whole repo: keep it together under a folder named after the repository.
    const into = prefix ? '' : `${repo}/`
    wanted = tree.tree
      .filter((e) => e.type === 'blob' && e.path.startsWith(base) && e.mode !== '120000')
      .map((e) => ({ remote: e.path, local: into + e.path.slice(base.length), executable: e.mode === '100755' }))
  }
  if (wanted.length === 0) throw new Error(`No files under "${prefix || '/'}" in ${label}`)

  // 4. download, never writing outside destDir.
  const root = path.resolve(destDir)
  await fs.mkdir(root, { recursive: true })
  progress(`Downloading ${wanted.length} file(s) from ${label} (${commit.slice(0, 7)}) to ${root}`)

  const written: string[] = []
  let next = 0
  let failed = false
  const worker = async () => {
    while (!failed && next < wanted.length) {
      const item = wanted[next++]
      const target = path.resolve(root, ...item.local.split('/'))
      if (target !== root && !target.startsWith(root + path.sep)) throw new Error(`Refusing to write outside destination: ${item.local}`)

      const res = await doFetch(`${RAW}/${owner}/${repo}/${commit}/${encodePath(item.remote)}`, {
        headers: token ? { Authorization: `Bearer ${token}` } : {},
      })
      if (!res.ok) throw new Error(`Failed to download ${item.remote}: HTTP ${res.status}`)
      const data = Buffer.from(await res.arrayBuffer())

      await fs.mkdir(path.dirname(target), { recursive: true })
      await fs.writeFile(target, data)
      if (item.executable || item.local.endsWith('.sh')) await fs.chmod(target, 0o755).catch(() => {})
      written.push(item.local)
      progress(`  ${item.local}`)
    }
  }
  await Promise.all(
    Array.from({ length: Math.min(CONCURRENCY, wanted.length) }, () =>
      worker().catch((err) => {
        failed = true
        throw err
      }),
    ),
  )

  written.sort()
  return { commit, files: written }
}
