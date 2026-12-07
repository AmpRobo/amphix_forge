import { useCallback, useEffect, useId, useRef, useState, type KeyboardEvent } from 'react'
import { cx } from '@/components/ui'

export interface SelectOption {
  value: string
  label?: string
}

/** Gap between the button and the list, and the list's maximum height (px). */
const GAP = 4
const MAX_LIST_HEIGHT = 288
/** Estimated row height, used to size the list before it is shown (px). */
const ROW_HEIGHT = 30

/**
 * Drop-in replacement for a native `<select>`.
 *
 * Some browsers open the native list on top of the control, so the option that
 * lands under the cursor is picked by the release of the opening click and the
 * list vanishes at once. This list always opens beside the button (below, or
 * above when there is no room), and an option is chosen only by a full click on
 * it. It lives in the top layer (Popover API), so scrolling containers do not
 * clip it; it closes on outside clicks, Escape, scrolling and resizing.
 */
export function Select({
  id,
  value,
  options,
  onChange,
  disabled,
  invalid,
  className,
  listClassName,
  'aria-label': ariaLabel,
}: {
  id?: string
  value: string
  options: SelectOption[]
  onChange: (value: string) => void
  disabled?: boolean
  invalid?: boolean
  /** Classes for the button (border, background, font). */
  className?: string
  /** Extra classes for the options (e.g. font). */
  listClassName?: string
  'aria-label'?: string
}) {
  const autoId = useId()
  const buttonId = id ?? `select-${autoId}`
  const listId = `${buttonId}-list`
  const button = useRef<HTMLButtonElement>(null)
  const list = useRef<HTMLUListElement>(null)
  const [open, setOpen] = useState(false)
  const [active, setActive] = useState(0)

  const selectedIndex = options.findIndex((o) => o.value === value)
  const current = options[selectedIndex]
  const optionId = (i: number) => `${listId}-${i}`

  /** Place the list right under the button, or above it when there is more room there. */
  const place = useCallback(() => {
    const b = button.current
    const l = list.current
    if (!b || !l) return
    const r = b.getBoundingClientRect()
    const below = window.innerHeight - r.bottom - GAP * 2
    const above = r.top - GAP * 2
    // Still hidden here, so estimate its height from the number of options.
    const wanted = Math.min(options.length * ROW_HEIGHT + 2 * GAP + 2, MAX_LIST_HEIGHT)
    const down = below >= wanted || below >= above
    l.style.left = `${Math.max(GAP, Math.min(r.left, window.innerWidth - r.width - GAP))}px`
    l.style.minWidth = `${r.width}px`
    l.style.maxHeight = `${Math.max(80, Math.min(MAX_LIST_HEIGHT, down ? below : above))}px`
    l.style.top = down ? `${r.bottom + GAP}px` : 'auto'
    l.style.bottom = down ? 'auto' : `${window.innerHeight - r.top + GAP}px`
  }, [options.length])

  const show = () => {
    if (disabled || !list.current || list.current.matches(':popover-open')) return
    list.current.showPopover()
  }
  const hide = () => {
    if (list.current?.matches(':popover-open')) list.current.hidePopover()
  }

  const choose = (i: number) => {
    const option = options[i]
    hide()
    button.current?.focus()
    if (option && option.value !== value) onChange(option.value)
  }

  // Track the popover state (it can also close by light dismiss or Escape).
  useEffect(() => {
    const l = list.current
    if (!l) return
    const onBeforeToggle = (e: Event) => {
      if ((e as ToggleEvent).newState === 'open') {
        place()
        setActive(Math.max(0, selectedIndex))
      }
    }
    const onToggle = (e: Event) => setOpen((e as ToggleEvent).newState === 'open')
    l.addEventListener('beforetoggle', onBeforeToggle)
    l.addEventListener('toggle', onToggle)
    return () => {
      l.removeEventListener('beforetoggle', onBeforeToggle)
      l.removeEventListener('toggle', onToggle)
    }
  }, [place, selectedIndex])

  // While open: the list is positioned for the button's current spot, so close
  // it when anything else scrolls or the window resizes; keep the active option visible.
  useEffect(() => {
    if (!open) return
    const onScroll = (e: Event) => {
      if (e.target !== list.current) hide()
    }
    window.addEventListener('scroll', onScroll, true)
    window.addEventListener('resize', hide)
    return () => {
      window.removeEventListener('scroll', onScroll, true)
      window.removeEventListener('resize', hide)
    }
  }, [open])

  useEffect(() => {
    if (open) document.getElementById(`${listId}-${active}`)?.scrollIntoView({ block: 'nearest' })
  }, [open, active, listId])

  // A disabled control must not keep its list open.
  useEffect(() => {
    if (disabled) hide()
  }, [disabled])

  const onKeyDown = (e: KeyboardEvent<HTMLButtonElement>) => {
    if (disabled || options.length === 0) return
    const last = options.length - 1
    const move = (i: number) => {
      e.preventDefault()
      if (!open) show()
      else setActive(Math.max(0, Math.min(last, i)))
    }
    switch (e.key) {
      case 'ArrowDown':
        return move(active + 1)
      case 'ArrowUp':
        return move(active - 1)
      case 'Home':
        return open && move(0)
      case 'End':
        return open && move(last)
      case 'Enter':
      case ' ':
        e.preventDefault()
        if (open) choose(active)
        else show()
        return
      case 'Tab':
        hide()
        return
      default:
        // Type-ahead: jump to the next option starting with the typed character.
        if (e.key.length === 1 && !e.ctrlKey && !e.metaKey && !e.altKey) {
          const key = e.key.toLowerCase()
          const start = open ? active : Math.max(0, selectedIndex)
          for (let n = 1; n <= options.length; n++) {
            const i = (start + n) % options.length
            if ((options[i].label ?? options[i].value).toLowerCase().startsWith(key)) {
              if (open) setActive(i)
              else if (options[i].value !== value) onChange(options[i].value)
              break
            }
          }
        }
    }
  }

  return (
    <>
      <button
        ref={button}
        id={buttonId}
        type='button'
        role='combobox'
        aria-haspopup='listbox'
        aria-expanded={open}
        aria-controls={listId}
        aria-activedescendant={open ? optionId(active) : undefined}
        aria-invalid={invalid || undefined}
        aria-label={ariaLabel}
        disabled={disabled}
        popoverTarget={listId}
        onKeyDown={onKeyDown}
        className={cx('flex items-center justify-between gap-2 text-left disabled:cursor-not-allowed disabled:opacity-50', className)}
      >
        <span className='min-w-0 truncate'>{current ? (current.label ?? current.value) : value}</span>
        <svg aria-hidden='true' viewBox='0 0 12 12' className={cx('h-3 w-3 shrink-0 text-ink-400 transition', open && 'rotate-180')}>
          <path d='M2.5 4.5 6 8l3.5-3.5' fill='none' stroke='currentColor' strokeWidth='1.5' strokeLinecap='round' strokeLinejoin='round' />
        </svg>
      </button>
      <ul
        ref={list}
        id={listId}
        role='listbox'
        popover='auto'
        aria-labelledby={ariaLabel ? undefined : buttonId}
        aria-label={ariaLabel}
        // `inset: auto` drops the UA popover centring; `place()` sets top/bottom/left.
        style={{ inset: 'auto', position: 'fixed' }}
        className='m-0 overflow-auto rounded-lg border border-ink-700 bg-ink-900 p-1 text-ink-50 shadow-xl shadow-black/40'
      >
        {options.map((o, i) => (
          <li
            key={o.value}
            id={optionId(i)}
            role='option'
            aria-selected={o.value === value}
            onMouseMove={() => i !== active && setActive(i)}
            // A full click on the option, never just the release of the opening click.
            onClick={() => choose(i)}
            className={cx(
              'cursor-pointer rounded-md px-2.5 py-1.5 whitespace-nowrap',
              listClassName,
              i === active ? 'bg-ink-800' : '',
              o.value === value ? 'text-accent' : 'text-ink-200',
            )}
          >
            {o.label ?? o.value}
          </li>
        ))}
      </ul>
    </>
  )
}
