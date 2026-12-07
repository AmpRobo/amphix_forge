import { useCallback, useEffect, useRef, useState, type ChangeEvent, type FormEvent, type InputHTMLAttributes } from 'react'
import type {
  ProvisionExit,
  ProvisionFolder,
  ProvisionOption,
  ProvisionOutput,
  ProvisionScript,
  ProvisionScriptInfo,
  ProvisionValues,
} from '@shared/ipc'
import { buildInvocation, checkIssue, optionIssue, visibleOptions } from '@shared/scriptHeader'
import { FolderPicker } from '@/components/FolderPicker'
import { FolderIcon, ScriptIcon, UpIcon } from '@/components/icons'
import { Select } from '@/components/Select'
import { Button, Card, cx } from '@/components/ui'
import { useI18n } from '@/i18n'
import { isWeb } from '@/platform'

const DIR_STORAGE_KEY = 'amphix.provision.dir'
const GITHUB_STORAGE_KEY = 'amphix.provision.github'
const VALUES_STORAGE_KEY = 'amphix.provision.values'
/** Saved alongside a script's option values: its last-used command (not a valid option name). */
const COMMAND_KEY = '@command'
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
  const { t } = useI18n()
  if (starting) return <span className='text-warn'>{t('run.starting')}</span>
  if (!run) return <span className='text-ink-400'>{t('run.idle')}</span>
  if (!run.exit) return <span className='animate-pulse text-warn'>{t('run.running', { name: run.name })}</span>
  const { code, signal, durationMs } = run.exit
  const secs = (durationMs / 1000).toFixed(1)
  if (code === 0) return <span className='text-ok'>{t('run.finished', { name: run.name, secs })}</span>
  return (
    <span className='text-danger'>
      {signal ? t('run.stopped', { name: run.name, signal, secs }) : t('run.failed', { name: run.name, code: code ?? '?', secs })}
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
  const { t } = useI18n()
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
      if (result.ok) onProgress(`${t('github.done', { count: result.files?.length ?? 0, commit: result.commit?.slice(0, 7) })}\n`)
      else onProgress(`${t('github.failed', { message: result.message ?? t('github.unknownError') })}\n`, 'stderr')
    } finally {
      busyRef.current = false
      setBusy(false)
      onDone()
    }
  }

  return (
    <Card title={t('github.title')}>
      <form onSubmit={submit} className='grid grid-cols-[minmax(0,2fr)_minmax(0,1fr)_minmax(0,1.4fr)_minmax(0,1fr)_auto] items-start gap-3'>
        <Field
          label={t('github.repo')}
          placeholder={t('github.repoPlaceholder')}
          value={form.url}
          onChange={set('url')}
          disabled={busy}
          required
        />
        <Field
          label={t('github.branch')}
          placeholder={t('github.branchPlaceholder')}
          value={form.ref}
          onChange={set('ref')}
          disabled={busy}
          hint={t('github.branchHint')}
        />
        <Field
          label={t('github.path')}
          placeholder={t('github.pathPlaceholder')}
          value={form.path}
          onChange={set('path')}
          disabled={busy}
          hint={t('github.pathHint')}
        />
        <Field
          label={t('github.token')}
          type='password'
          placeholder={t('github.tokenPlaceholder')}
          value={token}
          onChange={(e) => setToken(e.target.value)}
          disabled={busy}
          autoComplete='off'
          hint={t('github.tokenHint')}
        />
        <Button type='submit' variant='primary' className='mt-[18px]' disabled={busy || disabled || !dir || !form.url.trim()}>
          {busy ? t('github.downloading') : t('github.download')}
        </Button>
      </form>
      <p className='mt-2 text-[11px] text-ink-400'>{t('github.help')}</p>
    </Card>
  )
}

// ---------------------------------------------------------------- script options

/** Last-used option values (and `@command`), keyed by absolute script path. */
function loadSavedValues(script: string): ProvisionValues {
  try {
    const all = JSON.parse(localStorage.getItem(VALUES_STORAGE_KEY) ?? '{}') as Record<string, ProvisionValues>
    return all[script] ?? {}
  } catch {
    return {}
  }
}

function saveValues(script: string, values: ProvisionValues) {
  let all: Record<string, ProvisionValues> = {}
  try {
    all = JSON.parse(localStorage.getItem(VALUES_STORAGE_KEY) ?? '{}')
  } catch {
    // start over
  }
  // Merge: each command shows only its own options, so keep the others' values.
  all[script] = { ...all[script], ...values }
  localStorage.setItem(VALUES_STORAGE_KEY, JSON.stringify(all))
}

/** Defaults, overridden by saved values that are still valid for the current header. */
function initialValues(options: ProvisionOption[], saved: ProvisionValues): ProvisionValues {
  const values: ProvisionValues = {}
  for (const o of options) {
    const prev = saved[o.name]
    values[o.name] = prev !== undefined && !checkIssue(o, prev) ? prev : o.default
  }
  return values
}

function shellQuote(value: string) {
  return /^[A-Za-z0-9_./:@%+,=-]+$/.test(value) ? value : `'${value.replace(/'/g, `'\\''`)}'`
}

const inputClass =
  'w-full rounded-lg border bg-ink-950 px-3 py-1.5 font-mono text-xs text-ink-50 placeholder:text-ink-600 focus:outline-none disabled:opacity-50'

function OptionField({
  option,
  value,
  error,
  disabled,
  onChange,
}: {
  option: ProvisionOption
  value: string
  error?: string
  disabled: boolean
  onChange: (value: string) => void
}) {
  const border = error ? 'border-danger focus:border-danger' : 'border-ink-700 focus:border-accent'
  const id = `provision-opt-${option.name}`
  const label = (
    <span className='flex items-baseline justify-between gap-2'>
      <span className='truncate text-xs font-medium text-ink-200'>{option.label}</span>
      <code className='shrink-0 text-[10px] text-ink-600'>{option.name}</code>
    </span>
  )

  let control
  if (option.type === 'bool') {
    return (
      <div className='flex min-w-0 flex-col gap-1'>
        <label htmlFor={id} className='flex cursor-pointer items-center gap-2 rounded-lg border border-ink-700 bg-ink-950 px-3 py-[7px]'>
          <input
            id={id}
            type='checkbox'
            checked={value === 'true'}
            disabled={disabled}
            onChange={(e) => onChange(e.target.checked ? 'true' : 'false')}
            className='h-3.5 w-3.5 accent-[var(--color-accent)]'
          />
          <span className='min-w-0 flex-1'>{label}</span>
        </label>
        {option.help && <span className='text-[11px] text-ink-400'>{option.help}</span>}
      </div>
    )
  } else if (option.type === 'select') {
    control = (
      <Select
        id={id}
        value={value}
        options={(option.choices ?? []).map((c) => ({ value: c }))}
        disabled={disabled}
        invalid={!!error}
        onChange={onChange}
        className={cx(inputClass, border)}
        listClassName='font-mono text-xs'
      />
    )
  } else {
    control = (
      <input
        id={id}
        type={option.type === 'number' ? 'number' : 'text'}
        min={option.min}
        max={option.max}
        step='any'
        value={value}
        disabled={disabled}
        placeholder={option.type === 'number' ? [option.min, option.max].filter((n) => n !== undefined).join(' – ') : ''}
        onChange={(e) => onChange(e.target.value)}
        aria-invalid={error ? true : undefined}
        className={cx(inputClass, border)}
      />
    )
  }

  return (
    <div className='flex min-w-0 flex-col gap-1'>
      <label htmlFor={id}>{label}</label>
      {control}
      {error ? (
        <span className='text-[11px] text-danger'>{error}</span>
      ) : (
        option.help && <span className='text-[11px] text-ink-400'>{option.help}</span>
      )}
    </div>
  )
}

/** The `@command` picker: switching re-reads the header for that command's options. */
function CommandField({
  info,
  disabled,
  onCommand,
}: {
  info: ProvisionScriptInfo
  disabled: boolean
  onCommand: (command: string) => void
}) {
  const { t } = useI18n()
  const current = info.commands?.find((c) => c.name === info.command)
  return (
    <div className='flex min-w-0 flex-col gap-1'>
      <label htmlFor='provision-command' className='flex items-baseline justify-between gap-2'>
        <span className='truncate text-xs font-medium text-ink-200'>{t('options.command')}</span>
        <code className='shrink-0 text-[10px] text-ink-600'>@command</code>
      </label>
      <Select
        id='provision-command'
        value={info.command ?? ''}
        options={(info.commands ?? []).map((c) => ({ value: c.name, label: c.label === c.name ? c.name : `${c.name} — ${c.label}` }))}
        disabled={disabled}
        onChange={onCommand}
        className={cx(inputClass, 'border-ink-700 focus:border-accent')}
        listClassName='font-mono text-xs'
      />
      {current?.help && <span className='text-[11px] text-ink-400'>{current.help}</span>}
    </div>
  )
}

function ScriptOptions({
  name,
  info,
  values,
  errors,
  disabled,
  onChange,
  onCommand,
  onReset,
}: {
  name: string
  info?: ProvisionScriptInfo
  values: ProvisionValues
  errors: Record<string, string>
  disabled: boolean
  onChange: (name: string, value: string) => void
  onCommand: (command: string) => void
  onReset: () => void
}) {
  const { t, rich } = useI18n()
  const hasOptions = !!info?.options.length
  const hasCommands = !!info?.commands?.length
  // Only the options that apply to the current values (see `if:` in the header).
  const shown = info ? visibleOptions(info.options, values) : []
  return (
    <section aria-label={t('options.label')} className='min-h-0 overflow-auto border-t border-ink-800 px-4 py-3'>
      <header className='mb-2 flex items-center justify-between gap-3'>
        <h2 className='truncate text-[11px] font-semibold uppercase tracking-[0.18em] text-ink-400'>{info?.title ?? name}</h2>
        {hasOptions && (
          <Button variant='ghost' className='shrink-0 px-2 py-0.5 text-xs' onClick={onReset} disabled={disabled}>
            {t('options.reset')}
          </Button>
        )}
      </header>
      {!info && <p className='text-sm text-ink-400'>{t('options.reading')}</p>}
      {info && !info.ok && <p className='text-sm text-danger'>{info.message}</p>}
      {info?.description && <p className='mb-3 whitespace-pre-line text-sm text-ink-200'>{info.description}</p>}
      {(hasOptions || hasCommands) && (
        <div className='grid grid-cols-[repeat(auto-fill,minmax(220px,1fr))] gap-3'>
          {hasCommands && <CommandField info={info} disabled={disabled} onCommand={onCommand} />}
          {shown.map((o) => (
            <OptionField
              key={o.name}
              option={o}
              value={values[o.name] ?? o.default}
              error={errors[o.name]}
              disabled={disabled}
              onChange={(v) => onChange(o.name, v)}
            />
          ))}
        </div>
      )}
      {info?.ok && !hasOptions && !hasCommands && !info.description && (
        <p className='text-xs text-ink-400'>
          {rich('options.none', {
            description: <code className='text-ink-200'># @description …</code>,
            option: <code className='text-ink-200'># @option NAME TYPE "Label" DEFAULT</code>,
          })}
        </p>
      )}
      {info?.warnings.length ? (
        <ul className='mt-3 list-disc pl-5 text-[11px] text-warn'>
          {info.warnings.map((w) => (
            <li key={w}>{w}</li>
          ))}
        </ul>
      ) : null}
    </section>
  )
}

// ---------------------------------------------------------------- page

export function Provision() {
  const { t, rich } = useI18n()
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
  const [picking, setPicking] = useState(false)
  const [downloading, setDownloading] = useState(false)
  const [info, setInfo] = useState<ProvisionScriptInfo>()
  const [values, setValues] = useState<ProvisionValues>({})
  // Ignores `describe` answers that a newer request (e.g. a quick command switch) superseded.
  const describeSeq = useRef(0)
  const runIdRef = useRef<number | undefined>(undefined)
  // While `run()` is in flight the run id is unknown; output and exit events that
  // arrive in that window belong to the new run (only one script runs at a time).
  const startingRef = useRef(false)
  const earlyExitRef = useRef<ProvisionExit | undefined>(undefined)
  const bottom = useRef<HTMLDivElement>(null)

  const running = starting || (run !== undefined && !run.exit)
  const selectedPath = scripts.find((s) => s.name === selected)?.path

  const optionErrors: Record<string, string> = {}
  // Hidden options are not passed to the script, so they cannot block a run.
  for (const o of info ? visibleOptions(info.options, values) : []) {
    const issue = optionIssue(o, values[o.name] ?? o.default, info?.command)
    if (issue) optionErrors[o.name] = t(`check.${issue.code}`, { ...issue })
  }
  const hasOptionErrors = Object.keys(optionErrors).length > 0

  /** Read the header from disk for `command` (default: the last-used one) and fill the form. */
  const loadInfo = useCallback(
    async (command?: string) => {
      if (!dir || !selected || !selectedPath) {
        setInfo(undefined)
        return
      }
      const seq = ++describeSeq.current
      const saved = loadSavedValues(selectedPath)
      const next = await window.amphix.provision.describe(dir, selected, command ?? saved[COMMAND_KEY])
      if (seq !== describeSeq.current) return
      setInfo(next)
      setValues(initialValues(next.options, saved))
    },
    [dir, selected, selectedPath],
  )

  const changeCommand = (command: string) => {
    if (selectedPath) saveValues(selectedPath, { [COMMAND_KEY]: command })
    // Show the choice at once; the options follow when the header has been re-read.
    setInfo((prev) => prev && { ...prev, command })
    void loadInfo(command)
  }

  useEffect(() => {
    setInfo(undefined)
    void loadInfo()
  }, [loadInfo])

  const changeValue = (name: string, value: string) => {
    setValues((prev) => {
      const next = { ...prev, [name]: value }
      if (selectedPath) saveValues(selectedPath, next)
      return next
    })
  }

  const resetValues = () => {
    const defaults = initialValues(info?.options ?? [], {})
    setValues(defaults)
    if (selectedPath) saveValues(selectedPath, defaults)
  }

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
        if (chunk.runId === runIdRef.current || startingRef.current)
          setOutput((prev) => [...prev.slice(-MAX_OUTPUT_CHUNKS + 1), chunk])
      }),
      window.amphix.provision.onExit((exit) => {
        if (startingRef.current) earlyExitRef.current = exit
        else setRun((prev) => (prev && prev.id === exit.runId ? { ...prev, exit } : prev))
      }),
    ]
    return () => offs.forEach((off) => off())
  }, [])

  useEffect(() => {
    bottom.current?.scrollIntoView({ block: 'end' })
  }, [output.length])

  const choose = async () => {
    // No native folder picker in a browser: browse the server's folders instead.
    if (isWeb) {
      setPicking(true)
      return
    }
    const picked = await window.amphix.provision.chooseDir(dir)
    if (picked) setDir(picked)
  }

  const start = async (name = selected) => {
    if (!name || running || downloading) return
    // Double-clicking another script runs it with its saved values / defaults,
    // since the form only shows the selected script.
    let runValues = values
    let runInfo = info
    if (name !== selected) {
      const script = scripts.find((s) => s.name === name)
      const saved = script ? loadSavedValues(script.path) : {}
      runInfo = await window.amphix.provision.describe(dir, name, saved[COMMAND_KEY])
      runValues = initialValues(runInfo.options, saved)
    } else if (hasOptionErrors) {
      return
    }
    const runCommand = runInfo?.command

    // What the backend will run (it re-reads the header and builds the same thing).
    const invocation = runInfo ? buildInvocation(runInfo, runCommand, runValues) : { env: {}, args: [] }
    const preview =
      Object.entries(invocation.env)
        .map(([k, v]) => `${k}=${shellQuote(v)} `)
        .join('') + ['bash', name, ...invocation.args].map(shellQuote).join(' ')
    startingRef.current = true
    earlyExitRef.current = undefined
    setStarting(true)
    setRun(undefined)
    setOutput([{ runId: -1, stream: 'stdout', data: `$ ${preview}\n` }])
    const result = await window.amphix.provision.run(dir, name, runValues, runCommand).finally(() => {
      startingRef.current = false
    })
    setStarting(false)
    if (result.ok && result.runId !== undefined) {
      runIdRef.current = result.runId
      const earlyExit = earlyExitRef.current as ProvisionExit | undefined
      const early = earlyExit?.runId === result.runId ? earlyExit : undefined
      setRun({ id: result.runId, name, startedAt: Date.now(), exit: early })
    } else {
      runIdRef.current = undefined
      appendLocal(`${result.message ?? t('provision.couldNotStart')}\n`, 'stderr')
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
          <h1 className='text-lg font-semibold'>{t('provision.title')}</h1>
          <p className='truncate text-sm text-ink-400'>
            {rich('provision.subtitle', {
              dir: (
                <span className='font-mono text-xs text-ink-200' title={dir}>
                  {dir || '…'}
                </span>
              ),
            })}
          </p>
        </div>
        <div className='flex shrink-0 gap-2'>
          <Button variant={showGitHub ? 'primary' : 'secondary'} onClick={() => setShowGitHub((v) => !v)} aria-pressed={showGitHub}>
            GitHub
          </Button>
          <Button onClick={choose} disabled={running || downloading}>
            {t('provision.chooseFolder')}
          </Button>
          {/* Opens the system file manager, which only makes sense on the desktop. */}
          {!isWeb && (
            <Button variant='ghost' onClick={() => window.amphix.provision.openDir(dir)} disabled={!dir}>
              {t('provision.open')}
            </Button>
          )}
          <Button
            variant='ghost'
            onClick={() => {
              void refresh()
              void loadInfo()
            }}
            disabled={!dir}
          >
            {t('provision.refresh')}
          </Button>
        </div>
      </header>

      {picking && (
        <FolderPicker
          initialDir={dir}
          onSelect={(picked) => {
            setPicking(false)
            setDir(picked)
          }}
          onClose={() => setPicking(false)}
        />
      )}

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
          title={t('provision.listTitle', { folders: folders.length, scripts: scripts.length })}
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
              <li className='p-2 text-sm text-ink-400'>{t('provision.emptyFolder')}</li>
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
          {/* Run panel: status + buttons, then the selected script's options. */}
          <div className='flex max-h-[60%] shrink-0 flex-col rounded-xl border border-ink-700 bg-ink-900'>
            <div className='flex items-center justify-between gap-3 px-4 py-2.5'>
              <div className='truncate text-sm'>
                <RunStatus run={run} starting={starting} />
              </div>
              <div className='flex shrink-0 gap-2'>
                {running ? (
                  <Button variant='danger' onClick={stop} disabled={starting}>
                    {t('provision.stop')}
                  </Button>
                ) : (
                  <Button
                    variant='primary'
                    onClick={() => void start()}
                    disabled={!selected || downloading || !info || hasOptionErrors}
                    title={hasOptionErrors ? t('provision.fixOptions') : undefined}
                  >
                    {selected ? t('provision.run', { name: selected }) : t('provision.runNoScript')}
                  </Button>
                )}
                <Button variant='ghost' onClick={() => setOutput([])} disabled={output.length === 0}>
                  {t('provision.clear')}
                </Button>
              </div>
            </div>
            {selected && (
              <ScriptOptions
                name={selected}
                info={info}
                values={values}
                errors={optionErrors}
                disabled={running || downloading}
                onChange={changeValue}
                onCommand={changeCommand}
                onReset={resetValues}
              />
            )}
          </div>

          <div className='min-h-0 flex-1 overflow-auto rounded-xl border border-ink-700 bg-ink-900 p-3 font-mono text-xs leading-5 whitespace-pre-wrap break-all'>
            {output.length === 0 && <div className='text-ink-400'>{t('provision.outputEmpty')}</div>}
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
