import { useCallback, useEffect, useRef, useState, type ChangeEvent, type FormEvent, type InputHTMLAttributes } from 'react'
import type { ProvisionExit, ProvisionFolder, ProvisionOutput, ProvisionScript } from '@shared/ipc'
import { FolderIcon, ScriptIcon, UpIcon } from '@/components/icons'
import { Button, Card, cx } from '@/components/ui'

const DIR_STORAGE_KEY = 'amphix.provision.dir'
const GITHUB_STORAGE_KEY = 'amphix.provision.github'
const MAX_OUTPUT_CHUNKS = 5000

interface Run {
  id: number
  name: string
  startedAt: number
  exit?: ProvisionExit
}

function formatSize(bytes: number) {
  return bytes < 1024 ? `${bytes} B` : `${(bytes / 1024).toFixed(1)} KB`
}

function RunStatus({ run, starting }: { run?: Run; starting: boolean }) {
  if (starting) return <span className='text-warn'>Starting…</span>
  if (!run) return <span className='text-ink-400'>Idle</span>
  if (!run.exit) return <span className='animate-pulse text-warn'>Running {run.name}</span>
  const { code, signal, durationMs } = run.exit
  const secs = (durationMs / 1000).toFixed(1)
  if (code === 0) return <span className='text-ok'>{run.name} finished in {secs}s</span>
  return (
    <span className='text-danger'>
      {run.name} {signal ? `stopped (${signal})` : `failed with exit code ${code ?? '?'}`} after {secs}s
    </span>
  )
}

interface GitHubForm {
  url: string
  ref: string
  path: string
}

function loadGitHubForm(): GitHubForm {
  try {
    return { url: '', ref: '', path: '', ...JSON.parse(localStorage.getItem(GITHUB_STORAGE_KEY) ?? '{}') }
  } catch {
    return { url: '', ref: '', path: '' }
  }
}

function Field({ label, hint, ...props }: { label: string; hint?: string } & InputHTMLAttributes<HTMLInputElement>) {
  return (
    <label className='flex min-w-0 flex-col gap-1'>
      <span className='text-[11px] font-semibold uppercase tracking-[0.12em] text-ink-400'>{label}</span>
      <input
        {...props}
        className='rounded-lg border border-ink-700 bg-ink-950 px-3 py-1.5 font-mono text-xs text-ink-50 placeholder:text-ink-600 focus:border-accent focus:outline-none disabled:opacity-50'
      />
      {hint && <span className='text-[11px] text-ink-400'>{hint}</span>}
    </label>
  )
}

/** Pull a file or folder from a GitHub branch into the current provision folder. */
function GitHubDownload({
  dir,
  disabled,
  onStart,
  onProgress,
  onDone,
}: {
  dir: string
  disabled: boolean
  onStart: () => void
  onProgress: (line: string, stream?: ProvisionOutput['stream']) => void
  onDone: () => void
}) {
  const [form, setForm] = useState<GitHubForm>(loadGitHubForm)
  const [token, setToken] = useState('')
  const [busy, setBusy] = useState(false)
  // Set synchronously before invoking so no early progress message is dropped.
  const busyRef = useRef(false)

  useEffect(() => {
    localStorage.setItem(GITHUB_STORAGE_KEY, JSON.stringify(form))
  }, [form])

  useEffect(
    () =>
      window.amphix.provision.onDownloadProgress((message) => {
        if (busyRef.current) onProgress(`${message}\n`)
      }),
    [onProgress],
  )

  const set = (key: keyof GitHubForm) => (e: ChangeEvent<HTMLInputElement>) =>
    setForm((prev) => ({ ...prev, [key]: e.target.value }))

  const submit = async (e: FormEvent) => {
    e.preventDefault()
    if (busy || disabled || !form.url.trim()) return
    busyRef.current = true
    setBusy(true)
    onStart()
    try {
      const result = await window.amphix.provision.download({ ...form, destDir: dir, token: token || undefined })
      if (result.ok) onProgress(`Done: ${result.files?.length ?? 0} file(s) from commit ${result.commit?.slice(0, 7)}\n`)
      else onProgress(`Download failed: ${result.message ?? 'unknown error'}\n`, 'stderr')
    } finally {
      busyRef.current = false
      setBusy(false)
      onDone()
    }
  }

  return (
    <Card title='Download from GitHub'>
      <form onSubmit={submit} className='grid grid-cols-[minmax(0,2fr)_minmax(0,1fr)_minmax(0,1.4fr)_minmax(0,1fr)_auto] items-start gap-3'>
        <Field
          label='Repository'
          placeholder='owner/repo or https://github.com/owner/repo'
          value={form.url}
          onChange={set('url')}
          disabled={busy}
          required
        />
        <Field label='Branch' placeholder='default branch' value={form.ref} onChange={set('ref')} disabled={busy} hint='Branch, tag or commit' />
        <Field label='Path in repo' placeholder='whole repo → <repo>/' value={form.path} onChange={set('path')} disabled={busy} hint='Folder or single file' />
        <Field
          label='Token'
          type='password'
          placeholder='optional'
          value={token}
          onChange={(e) => setToken(e.target.value)}
          disabled={busy}
          autoComplete='off'
          hint='Private repos only'
        />
        <Button type='submit' variant='primary' className='mt-[18px]' disabled={busy || disabled || !dir || !form.url.trim()}>
          {busy ? 'Downloading…' : 'Download'}
        </Button>
      </form>
      <p className='mt-2 text-[11px] text-ink-400'>
        Files are written into the current folder, overwriting files with the same name. With a path, that folder's contents (or
        that file) go directly into it, keeping sub-folders; with no path the whole repository goes into a sub-folder named after
        the repo.
      </p>
    </Card>
  )
}

export function Provision() {
  const [dir, setDir] = useState<string>(() => localStorage.getItem(DIR_STORAGE_KEY) ?? '')
  const [scripts, setScripts] = useState<ProvisionScript[]>([])
  const [folders, setFolders] = useState<ProvisionFolder[]>([])
  const [parent, setParent] = useState<string>()
  const [listError, setListError] = useState<string>()
  const [selected, setSelected] = useState<string>()
  const [run, setRun] = useState<Run>()
  const [starting, setStarting] = useState(false)
  const [output, setOutput] = useState<ProvisionOutput[]>([])
  const [showGitHub, setShowGitHub] = useState(false)
  const [downloading, setDownloading] = useState(false)
  const runIdRef = useRef<number | undefined>(undefined)
  const bottom = useRef<HTMLDivElement>(null)

  const running = starting || (run !== undefined && !run.exit)

  // First launch: fall back to <userData>/provision.
  useEffect(() => {
    if (!dir) window.amphix.provision.defaultDir().then(setDir)
  }, [dir])

  const refresh = useCallback(async () => {
    if (!dir) return
    const result = await window.amphix.provision.list(dir)
    setScripts(result.scripts)
    setFolders(result.folders)
    setParent(result.parent)
    setListError(result.ok ? undefined : result.message)
    setSelected((prev) => (prev && result.scripts.some((s) => s.name === prev) ? prev : result.scripts[0]?.name))
  }, [dir])

  useEffect(() => {
    if (dir) localStorage.setItem(DIR_STORAGE_KEY, dir)
    void refresh()
  }, [dir, refresh])

  useEffect(() => {
    const offs = [
      window.amphix.provision.onOutput((chunk) => {
        if (chunk.runId === runIdRef.current) setOutput((prev) => [...prev.slice(-MAX_OUTPUT_CHUNKS + 1), chunk])
      }),
      window.amphix.provision.onExit((exit) => {
        setRun((prev) => (prev && prev.id === exit.runId ? { ...prev, exit } : prev))
      }),
    ]
    return () => offs.forEach((off) => off())
  }, [])

  useEffect(() => {
    bottom.current?.scrollIntoView({ block: 'end' })
  }, [output.length])

  const choose = async () => {
    const picked = await window.amphix.provision.chooseDir(dir)
    if (picked) setDir(picked)
  }

  const start = async (name = selected) => {
    if (!name || running || downloading) return
    setStarting(true)
    setOutput([])
    setRun(undefined)
    const result = await window.amphix.provision.run(dir, name)
    setStarting(false)
    if (result.ok && result.runId !== undefined) {
      runIdRef.current = result.runId
      setRun({ id: result.runId, name, startedAt: Date.now() })
    } else {
      runIdRef.current = undefined
      setOutput([{ runId: -1, stream: 'stderr', data: `${result.message ?? 'Could not start script'}\n` }])
    }
  }

  const appendLocal = useCallback((data: string, stream: ProvisionOutput['stream'] = 'stdout') => {
    setOutput((prev) => [...prev.slice(-MAX_OUTPUT_CHUNKS + 1), { runId: -1, stream, data }])
  }, [])

  const downloadStarted = useCallback(() => {
    runIdRef.current = undefined
    setRun(undefined)
    setOutput([])
    setDownloading(true)
  }, [])

  const downloadDone = useCallback(() => {
    setDownloading(false)
    void refresh()
  }, [refresh])

  const stop = () => {
    if (run && !run.exit) void window.amphix.provision.stop(run.id)
  }

  return (
    <div className='flex h-full flex-col gap-4'>
      <header className='flex items-center justify-between gap-4'>
        <div className='min-w-0'>
          <h1 className='text-lg font-semibold'>Provision</h1>
          <p className='truncate text-sm text-ink-400'>
            Run shell scripts from{' '}
            <span className='font-mono text-xs text-ink-200' title={dir}>
              {dir || '…'}
            </span>
          </p>
        </div>
        <div className='flex shrink-0 gap-2'>
          <Button variant={showGitHub ? 'primary' : 'secondary'} onClick={() => setShowGitHub((v) => !v)} aria-pressed={showGitHub}>
            GitHub
          </Button>
          <Button onClick={choose} disabled={running || downloading}>
            Choose folder
          </Button>
          <Button variant='ghost' onClick={() => window.amphix.provision.openDir(dir)} disabled={!dir}>
            Open
          </Button>
          <Button variant='ghost' onClick={() => void refresh()} disabled={!dir}>
            Refresh
          </Button>
        </div>
      </header>

      {showGitHub && (
        <GitHubDownload
          dir={dir}
          disabled={running}
          onStart={downloadStarted}
          onProgress={appendLocal}
          onDone={downloadDone}
        />
      )}

      <div className='grid min-h-0 flex-1 grid-cols-[280px_1fr] gap-4'>
        <Card
          title={`Folders (${folders.length}) · Scripts (${scripts.length})`}
          className='flex min-h-0 flex-col [&>div]:min-h-0 [&>div]:flex-1 [&>div]:overflow-auto [&>div]:p-2'
        >
          {listError && <p className='p-2 text-sm text-danger'>{listError}</p>}
          <ul className='flex flex-col gap-0.5'>
            {parent && (
              <li>
                <button
                  onClick={() => setDir(parent)}
                  disabled={running || downloading}
                  title={parent}
                  className='flex w-full items-center gap-2 rounded-lg px-3 py-2 text-left text-sm text-ink-400 transition hover:bg-ink-850 disabled:cursor-not-allowed'
                >
                  <UpIcon className='shrink-0' />
                  <span className='font-mono text-xs'>..</span>
                </button>
              </li>
            )}
            {folders.map((f) => (
              <li key={f.name}>
                <button
                  onClick={() => setDir(f.path)}
                  disabled={running || downloading}
                  title={f.path}
                  className='flex w-full items-center gap-2 rounded-lg px-3 py-2 text-left text-sm text-ink-200 transition hover:bg-ink-850 disabled:cursor-not-allowed'
                >
                  <FolderIcon className='shrink-0 text-accent' />
                  <span className='truncate font-mono text-xs'>{f.name}/</span>
                </button>
              </li>
            ))}
            {!listError && folders.length === 0 && scripts.length === 0 && (
              <li className='p-2 text-sm text-ink-400'>This folder is empty (no sub-folders or .sh files).</li>
            )}
            {scripts.map((s) => {
              const active = s.name === selected
              return (
                <li key={s.name}>
                  <button
                    onClick={() => setSelected(s.name)}
                    onDoubleClick={() => void start(s.name)}
                    disabled={running || downloading}
                    aria-pressed={active}
                    className={cx(
                      'flex w-full items-center justify-between gap-2 rounded-lg px-3 py-2 text-left text-sm transition disabled:cursor-not-allowed',
                      active ? 'bg-ink-800 text-ink-50' : 'text-ink-200 hover:bg-ink-850',
                    )}
                  >
                    <span className='flex min-w-0 items-center gap-2'>
                      <ScriptIcon className='shrink-0 text-ink-400' />
                      <span className='truncate font-mono text-xs'>{s.name}</span>
                    </span>
                    <span className='shrink-0 text-[11px] text-ink-400'>{formatSize(s.size)}</span>
                  </button>
                </li>
              )
            })}
          </ul>
        </Card>

        <div className='flex min-h-0 flex-col gap-3'>
          <div className='flex items-center justify-between gap-3 rounded-xl border border-ink-700 bg-ink-900 px-4 py-2.5'>
            <div className='truncate text-sm'>
              <RunStatus run={run} starting={starting} />
            </div>
            <div className='flex shrink-0 gap-2'>
              {running ? (
                <Button variant='danger' onClick={stop} disabled={starting}>
                  Stop
                </Button>
              ) : (
                <Button variant='primary' onClick={() => void start()} disabled={!selected || downloading}>
                  Run {selected ?? ''}
                </Button>
              )}
              <Button variant='ghost' onClick={() => setOutput([])} disabled={output.length === 0}>
                Clear
              </Button>
            </div>
          </div>

          <div className='min-h-0 flex-1 overflow-auto rounded-xl border border-ink-700 bg-ink-900 p-3 font-mono text-xs leading-5 whitespace-pre-wrap break-all'>
            {output.length === 0 && <div className='text-ink-400'>Script output appears here.</div>}
            {output.map((chunk, i) => (
              <span key={i} className={chunk.stream === 'stderr' ? 'text-danger' : 'text-ink-200'}>
                {chunk.data}
              </span>
            ))}
            <div ref={bottom} />
          </div>
        </div>
      </div>
    </div>
  )
}
