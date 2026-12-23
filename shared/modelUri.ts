/** `package://p/a/../b.obj` -> `package://p/b.obj`, the way the bridge names files. */
export function normalizeUri(uri: string): string {
  const match = /^([a-z]+:\/\/)(.*)$/i.exec(uri.trim())
  if (!match) return uri
  const levels: string[] = []
  for (const level of match[2].split('/')) {
    if (level === '..') levels.pop()
    else if (level !== '' && level !== '.') levels.push(level)
  }
  return match[1] + (match[2].startsWith('/') ? '/' : '') + levels.join('/')
}
