// A level picked from a short menu: the current one as a colored pill (gray for none, blue for reading,
// green for doing, amber for asking first, red for never), and a click opens the choices, each with a
// line on what it means. It takes the place of a row of three buttons repeated on every line, which read
// as a wall of options. The choices stay a radiogroup, kept in the page while closed, so a keyboard, a
// screen reader and the tests reach them the same way.
import { useCallback, useEffect, useRef, useState, type CSSProperties, type ReactNode } from 'react'
import { pressOnce } from '../held-key'
import { radioKeys } from '../radio-keys'

export type PillTone = 'off' | 'read' | 'write' | 'ask' | 'never'
export interface PillOption<T extends string> {
  value: T
  label: string
  hint?: string
  tone: PillTone
  disabled?: boolean
  title?: string // why it's disabled
}

// `placeholder`: what the pill says while no option is picked yet (a tool with no class).
export function AccessPill<T extends string>({ value, options, label, onChange, disabled = false, placeholder, 'data-ui': of }: { value: T | null; options: PillOption<T>[]; label: string; onChange: (v: T) => void; disabled?: boolean; placeholder?: string; 'data-ui'?: string }): ReactNode {
  const [open, setOpen] = useState(false)
  const [at, setAt] = useState<CSSProperties>({})
  const root = useRef<HTMLSpanElement>(null)
  const button = useRef<HTMLButtonElement>(null)
  const current = options.find((o) => o.value === value) ?? (placeholder ? { label: placeholder, tone: 'off' as const } : options[0]!)
  // The menu hides with what the keyboard is on in it, and the next Tab would start again from the top of the page: the
  // keyboard goes back to the pill first, unless it is elsewhere by then. A click outside takes it where it lands.
  const close = useCallback((): void => {
    if (root.current?.contains(document.activeElement) === true) {
      button.current?.focus({ preventScroll: true })
    }
    setOpen(false)
  }, [])
  useEffect(() => {
    if (!open) return
    const away = (e: MouseEvent): void => {
      if (!root.current?.contains(e.target as Node)) setOpen(false)
    }
    const esc = (e: KeyboardEvent): void => {
      if (e.key === 'Escape') (e.stopPropagation(), close())
    }
    // The menu is placed on the window (it would be cut by a dialog that scrolls): a scroll elsewhere closes it.
    const scrolled = (e: Event): void => {
      if (!root.current?.contains(e.target as Node)) close()
    }
    document.addEventListener('mousedown', away)
    document.addEventListener('keydown', esc, true)
    window.addEventListener('scroll', scrolled, true)
    return () => (document.removeEventListener('mousedown', away), document.removeEventListener('keydown', esc, true), window.removeEventListener('scroll', scrolled, true))
  }, [open, close])
  const toggle = (): void => {
    // Placed on the window, under the pill and lined up with its right edge; near the bottom, above it.
    const box = root.current?.getBoundingClientRect?.()
    if (box && typeof window.innerHeight === 'number') {
      const up = box.bottom + 220 > window.innerHeight
      setAt({ position: 'fixed', right: Math.max(8, window.innerWidth - box.right), ...(up ? { top: 'auto', bottom: window.innerHeight - box.top + 6 } : { top: box.bottom + 6 }) })
    }
    setOpen(!open)
  }
  return (
    <span className={`pill-pick ${open ? 'is-open' : ''}`} ref={root} data-ui-of={of}>
      <button ref={button} type="button" className={`pill-pick__btn tone-${current.tone}`} aria-haspopup="true" aria-expanded={open} aria-label={`${label}: ${current.label}`} disabled={disabled} onClick={toggle} onKeyDown={pressOnce}>
        {current.label}
        <svg width="10" height="10" viewBox="0 0 10 10" fill="none" stroke="currentColor" strokeWidth="1.6" aria-hidden>
          <path d="M2 4l3 3 3-3" />
        </svg>
      </button>
      <span className="pill-pick__menu" style={at} role="radiogroup" {...radioKeys('moves')} aria-label={label} hidden={!open}>
        {options.map((o) => (
          <button
            key={o.value}
            type="button"
            role="radio"
            aria-checked={o.value === value}
            className={o.value === value ? 'is-active' : ''}
            disabled={disabled || o.disabled}
            title={o.title}
            onClick={() => {
              close()
              if (o.value !== value) onChange(o.value)
            }}
          >
            <b className={`pill-pick__dot tone-${o.tone}`} aria-hidden />
            <span>
              <strong>{o.label}</strong>
              {o.hint && <small>{o.hint}</small>}
            </span>
          </button>
        ))}
      </span>
    </span>
  )
}
