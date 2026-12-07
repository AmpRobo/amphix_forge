import { useEffect, useRef, useState, type FormEvent } from 'react'
import type { ProvisionPasswordRequest } from '@shared/ipc'
import { Button } from '@/components/ui'
import { useI18n } from '@/i18n'
import { isWeb } from '@/platform'

const LOCAL_HOSTS = new Set(['localhost', '127.0.0.1', '[::1]'])

/** True when the password would cross the network without TLS (web version only). */
const insecureTransport = isWeb && location.protocol === 'http:' && !LOCAL_HOSTS.has(location.hostname)

/**
 * Modal shown on any page when a running provision script's `sudo` asks for a
 * password (see `backend/askpass.ts`). The password goes straight to sudo and is
 * cleared from memory here once sent; it is never stored.
 */
export function PasswordPrompt() {
  const { t } = useI18n()
  const [queue, setQueue] = useState<ProvisionPasswordRequest[]>([])
  const [password, setPassword] = useState('')
  const dialog = useRef<HTMLDialogElement>(null)
  const input = useRef<HTMLInputElement>(null)
  const current = queue[0]

  useEffect(() => {
    const remove = (requestId: string) => setQueue((prev) => prev.filter((r) => r.requestId !== requestId))
    const offs = [
      window.amphix.provision.onPasswordRequest((request) =>
        setQueue((prev) => (prev.some((r) => r.requestId === request.requestId) ? prev : [...prev, request])),
      ),
      window.amphix.provision.onPasswordDone(({ requestId }) => remove(requestId)),
    ]
    // Prompts that opened before this window did.
    void window.amphix.provision.pendingPasswords().then((open) =>
      setQueue((prev) => [...prev, ...open.filter((r) => !prev.some((p) => p.requestId === r.requestId))]),
    )
    return () => offs.forEach((off) => off())
  }, [])

  useEffect(() => {
    const el = dialog.current
    if (!el) return
    if (current && !el.open) el.showModal()
    if (!current && el.open) el.close()
    setPassword('')
    if (current) input.current?.focus()
  }, [current])

  const answer = (value?: string) => {
    if (!current) return
    const { requestId } = current
    setPassword('')
    setQueue((prev) => prev.filter((r) => r.requestId !== requestId))
    void window.amphix.provision.answerPassword(requestId, value)
  }

  const submit = (e: FormEvent) => {
    e.preventDefault()
    answer(password)
  }

  return (
    <dialog
      ref={dialog}
      // Escape cancels this prompt (sudo then fails or asks again).
      onCancel={(e) => {
        e.preventDefault()
        answer(undefined)
      }}
      aria-labelledby='password-prompt-title'
      className='m-auto w-[min(440px,92vw)] rounded-xl border border-ink-700 bg-ink-900 p-0 text-ink-50 backdrop:bg-black/60'
    >
      {current && (
        <form onSubmit={submit} className='flex flex-col'>
          <header className='border-b border-ink-800 px-4 py-3'>
            <h2 id='password-prompt-title' className='text-sm font-semibold'>
              {t('password.title')}
            </h2>
            <p className='text-xs text-ink-400'>{t('password.body', { name: current.name })}</p>
          </header>
          <div className='flex flex-col gap-2 px-4 py-3'>
            <label htmlFor='password-prompt-input' className='font-mono text-xs text-ink-200'>
              {current.prompt.trim() || t('password.placeholder')}
            </label>
            <input
              id='password-prompt-input'
              ref={input}
              type='password'
              value={password}
              onChange={(e) => setPassword(e.target.value)}
              autoComplete='off'
              spellCheck={false}
              placeholder={t('password.placeholder')}
              className='rounded-lg border border-ink-700 bg-ink-950 px-3 py-1.5 font-mono text-xs text-ink-50 placeholder:text-ink-600 focus:border-accent focus:outline-none'
            />
            <p className='text-[11px] text-ink-400'>{t('password.note')}</p>
            {insecureTransport && <p className='text-[11px] text-warn'>{t('password.insecure')}</p>}
          </div>
          <footer className='flex justify-end gap-2 border-t border-ink-800 px-4 py-3'>
            <Button type='button' variant='ghost' onClick={() => answer(undefined)}>
              {t('password.cancel')}
            </Button>
            <Button type='submit' variant='primary'>
              {t('password.ok')}
            </Button>
          </footer>
        </form>
      )}
    </dialog>
  )
}
