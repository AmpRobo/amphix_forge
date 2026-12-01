import { useCallback, useEffect, useRef, useState } from 'react'
import type { ProvisionExit, ProvisionOutput, ProvisionScript } from '@shared/ipc'
import { Button, Card, cx } from '@/components/ui'

const DIR_STORAGE_KEY = 'amphix.provision.dir'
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

export function Provision() {
  const [dir, setDir] = useState<string>(() => localStorage.getItem(DIR_STORAGE_KEY) ?? '')
  const [scripts, setScripts] = useState<ProvisionScript[]>([])
  const [listError, setListError] = useState<string>()
  const [selected, setSelected] = useState<string>()
  const [run, setRun] = useState<Run>()
  const [starting, setStarting] = useState(false)
  const [output, setOutput] = useState<ProvisionOutput[]>([])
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
    if (!name || running) return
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
          <Button onClick={choose} disabled={running}>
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

      <div className='grid min-h-0 flex-1 grid-cols-[280px_1fr] gap-4'>
        <Card title={`Scripts (${scripts.length})`} className='flex min-h-0 flex-col [&>div]:min-h-0 [&>div]:flex-1 [&>div]:overflow-auto [&>div]:p-2'>
          {listError && <p className='p-2 text-sm text-danger'>{listError}</p>}
          {!listError && scripts.length === 0 && (
            <p className='p-2 text-sm text-ink-400'>No .sh files in this folder.</p>
          )}
          <ul className='flex flex-col gap-0.5'>
            {scripts.map((s) => {
              const active = s.name === selected
              return (
                <li key={s.name}>
                  <button
                    onClick={() => setSelected(s.name)}
                    onDoubleClick={() => void start(s.name)}
                    disabled={running}
                    aria-pressed={active}
                    className={cx(
                      'flex w-full items-center justify-between gap-2 rounded-lg px-3 py-2 text-left text-sm transition disabled:cursor-not-allowed',
                      active ? 'bg-ink-800 text-ink-50' : 'text-ink-200 hover:bg-ink-850',
                    )}
                  >
                    <span className='truncate font-mono text-xs'>{s.name}</span>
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
                <Button variant='primary' onClick={() => void start()} disabled={!selected}>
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
