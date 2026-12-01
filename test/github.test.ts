import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { describe, expect, it } from 'vitest'
import { downloadFromGitHub, parseGitHubSource } from '../electron/main/github'

describe('parseGitHubSource', () => {
  it('accepts owner/repo shorthand and plain URLs', () => {
    expect(parseGitHubSource('AmpRobo/setup')).toEqual({ owner: 'AmpRobo', repo: 'setup', ref: '', path: '' })
    expect(parseGitHubSource('https://github.com/AmpRobo/setup.git')).toMatchObject({ owner: 'AmpRobo', repo: 'setup' })
    expect(parseGitHubSource('git@github.com:AmpRobo/setup.git')).toMatchObject({ owner: 'AmpRobo', repo: 'setup' })
  })

  it('reads branch and path from tree/blob URLs', () => {
    expect(parseGitHubSource('https://github.com/a/b/tree/dev/scripts/jetson')).toEqual({
      owner: 'a',
      repo: 'b',
      ref: 'dev',
      path: 'scripts/jetson',
    })
    expect(parseGitHubSource('github.com/a/b/blob/main/install.sh')).toMatchObject({ ref: 'main', path: 'install.sh' })
  })

  it('lets explicit branch and path override the URL', () => {
    expect(parseGitHubSource('https://github.com/a/b/tree/dev/x', 'feature/y', '/scripts/')).toMatchObject({
      ref: 'feature/y',
      path: 'scripts',
    })
  })

  it('rejects bad input', () => {
    expect(() => parseGitHubSource('')).toThrow()
    expect(() => parseGitHubSource('https://gitlab.com/a/b')).toThrow()
    expect(() => parseGitHubSource('onlyowner')).toThrow()
    expect(() => parseGitHubSource('a/b', '', '../etc')).toThrow()
  })
})

describe('downloadFromGitHub', () => {
  const sha = 'a'.repeat(40)
  const tree = [
    { path: 'README.md', type: 'blob', mode: '100644' },
    { path: 'scripts', type: 'tree', mode: '040000' },
    { path: 'scripts/10-a.sh', type: 'blob', mode: '100755' },
    { path: 'scripts/lib', type: 'tree', mode: '040000' },
    { path: 'scripts/lib/util.sh', type: 'blob', mode: '100644' },
    { path: 'scripts/link', type: 'blob', mode: '120000' },
  ]
  const requests: string[] = []
  const fakeFetch = (async (input: string | URL | Request) => {
    const url = String(input)
    requests.push(url)
    if (url.includes('/commits/')) return new Response(sha)
    if (url.includes('/git/trees/')) return Response.json({ tree, truncated: false })
    const m = url.match(/raw\.githubusercontent\.com\/o\/r\/a+\/(.+)$/)
    if (m) return new Response(`content of ${decodeURIComponent(m[1])}`)
    return new Response('nope', { status: 404 })
  }) as typeof fetch

  const tmp = () => fs.mkdtempSync(path.join(os.tmpdir(), 'amphix-gh-'))

  it('downloads a folder into the destination, keeping sub-folders', async () => {
    const dest = tmp()
    const result = await downloadFromGitHub({ owner: 'o', repo: 'r', ref: 'dev', path: 'scripts' }, dest, { fetch: fakeFetch })
    expect(result.commit).toBe(sha)
    expect(result.files).toEqual(['10-a.sh', 'lib/util.sh'])
    expect(fs.readFileSync(path.join(dest, '10-a.sh'), 'utf8')).toBe('content of scripts/10-a.sh')
    expect(fs.readFileSync(path.join(dest, 'lib/util.sh'), 'utf8')).toBe('content of scripts/lib/util.sh')
    expect(requests.some((u) => u.endsWith('/commits/dev'))).toBe(true)
  })

  it('downloads a single file by its basename', async () => {
    const dest = tmp()
    const result = await downloadFromGitHub({ owner: 'o', repo: 'r', ref: '', path: 'scripts/lib/util.sh' }, dest, { fetch: fakeFetch })
    expect(result.files).toEqual(['util.sh'])
    expect(fs.existsSync(path.join(dest, 'util.sh'))).toBe(true)
  })

  it('puts a whole-repo download in a folder named after the repo', async () => {
    const dest = tmp()
    const result = await downloadFromGitHub({ owner: 'o', repo: 'r', ref: '', path: '' }, dest, { fetch: fakeFetch })
    expect(result.files).toEqual(['r/README.md', 'r/scripts/10-a.sh', 'r/scripts/lib/util.sh'])
    expect(fs.readFileSync(path.join(dest, 'r/README.md'), 'utf8')).toBe('content of README.md')
    expect(fs.existsSync(path.join(dest, 'README.md'))).toBe(false)
  })

  it('fails on a missing path', async () => {
    await expect(
      downloadFromGitHub({ owner: 'o', repo: 'r', ref: '', path: 'nope' }, tmp(), { fetch: fakeFetch }),
    ).rejects.toThrow(/does not exist/)
  })
})
