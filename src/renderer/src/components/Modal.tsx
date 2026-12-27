import { useEffect, useLayoutEffect, useRef, useState, type ReactNode } from 'react'
import { L } from '../../../shared/lang'
import type { UsageWindow } from '../../../shared/usage-actions'
import { followEnter } from '../held-enter'
import { openedWindow } from '../usage'
import { Icon } from './ui'

// Open windows, newest last: Esc and Tab belong to the one on top only.
const openModals: object[] = []
// What does something in a window, unlike a way out of it: the main button, a switch, a choice.
const DOES = '.btn--primary, .btn--danger, [type="submit"], [role="switch"], [role="radio"], [role="checkbox"], [aria-pressed], [data-use]'
const FOCUSABLE = 'button:not([disabled], [tabindex="-1"]), [href], input:not([disabled]), select:not([disabled]), textarea:not([disabled]), [tabindex]:not([tabindex="-1"])'

// The page inside the app, such as a mini app's, that gets the focus back once Enter is let go. Its keys go to it and not
// to this window (held-enter.ts): one still held down would press the button there that asked, and it would ask again.
let owed: HTMLElement | null = null
const nothingHasFocus = (): boolean => !document.activeElement || document.activeElement === document.body
// What has the focus, or is about to get it back from the window before: a page may ask for something else on hearing a no,
// with Enter not let go yet.
const whatHasFocus = (): HTMLElement | null => (owed && nothingHasFocus() ? owed : (document.activeElement as HTMLElement | null))

// Closing plays the opening back, quicker (transitions.dev modal: open --duration-fast, close
// --duration-quick, both from --scale-large): the card shrinks a little as the shade fades, and the
// window goes once it has. Where nothing can animate (reduced motion, a DOM without animate) it
// goes at once. Inert meanwhile, so a second click or Esc doesn't close what's behind it.
function closeAnimated(shade: HTMLElement | null, done: () => void): void {
  if (!shade?.animate) return done()
  if (shade.hasAttribute('inert')) return
  if (window.matchMedia?.('(prefers-reduced-motion: reduce)').matches) return done()
  shade.setAttribute('inert', '')
  const css = getComputedStyle(shade)
  const timing = { duration: parseFloat(css.getPropertyValue('--duration-quick')) || 150, easing: css.getPropertyValue('--ease-smooth-out').trim() || 'ease-out', fill: 'forwards' as const }
  shade.firstElementChild?.animate({ transform: `scale(${css.getPropertyValue('--scale-large').trim() || 0.96})` }, timing)
  shade.animate({ opacity: 0 }, timing).finished.then(done, done)
}

// `className`: a card of another size (the news after an update). `variant: 'form'`: a form
// that draws its own heading (a routine, a skill). `actions`: buttons beside the close one. `usage`: which
// window it is, for the usage data (usage.ts), which also hears whether anything in it was used. The windows
// only PopOS has say none: its PostgreSQL server keeps no usage data. `onClosing`: at the press that closes
// it, where `onClose` comes once it has faded.
export function Modal({ usage, title, onClose, onClosing, children, className, variant = 'dialog', actions }: {
  usage?: UsageWindow
  title: string
  onClose: () => void
  onClosing?: () => void
  children: ReactNode
  className?: string
  variant?: 'dialog' | 'form'
  actions?: ReactNode
}): ReactNode {
  const card = useRef<HTMLDivElement>(null)
  const shade = useRef<HTMLDivElement>(null)
  const open = useRef(true)
  const touched = useRef(false)
  const close = useRef(onClose)
  close.current = (): void => {
    onClosing?.()
    closeAnimated(shade.current, () => open.current && onClose())
  }
  // What had the focus before a field inside took it (autoFocus runs before the effect below).
  const [opener] = useState(() => (typeof document === 'undefined' ? null : whatHasFocus()))
  useEffect(() => {
    if (!usage) return
    const closed = openedWindow(usage)
    return () => closed(touched.current)
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [])
  // As the window gets to the page, with the focus: when it opens once the server answers, the browser may draw it before
  // the effect below runs, and an Enter still held down would act meanwhile.
  const letEnterGo = useRef<ReturnType<typeof followEnter>>(undefined)
  useLayoutEffect(() => (letEnterGo.current = followEnter()), [])
  useEffect(() => {
    const me = {}
    open.current = true
    openModals.push(me)
    const before = whatHasFocus()
    owed = null
    const taken = !!card.current?.contains(before)
    if (!taken) card.current?.querySelector<HTMLElement>(FOCUSABLE)?.focus()
    // Captured before the page's own keys, so an Esc here doesn't also close what's behind.
    const keys = (e: KeyboardEvent): void => {
      if (openModals[openModals.length - 1] !== me) return
      // Esc with a select's menu open closes just the menu (it's in a portal, outside the card).
      // …and the same for an open level's menu (AccessPill), which closes itself.
      if (e.key === 'Escape' && e.target instanceof Element && e.target.closest('.select__menu, .pill-pick.is-open')) return
      if (e.key === 'Escape') {
        e.stopImmediatePropagation()
        e.preventDefault()
        close.current()
      } else if (e.key === 'Tab' && card.current) {
        // Someone calling is over the window too, and is answered from it.
        const all = [...card.current.querySelectorAll<HTMLElement>(FOCUSABLE), ...document.querySelectorAll<HTMLElement>('.call-rings button:not([disabled])')]
        const at = all.findIndex((one) => one.isSameNode(document.activeElement))
        const inside = card.current.contains(document.activeElement)
        const next = e.shiftKey ? all.at(at <= 0 ? -1 : at - 1) : all[(at + 1) % all.length]
        // On words left where a button was, which Tab doesn't stop at, the browser goes on from there while the window
        // still has a stop that way. On what isn't known here, such as a fold's words, it always does.
        const places = [...card.current.querySelectorAll<HTMLElement>(`${FOCUSABLE}, [tabindex="-1"]`)]
        const here = places.findIndex((one) => one.isSameNode(document.activeElement))
        const ahead = e.shiftKey ? places.slice(0, here) : places.slice(here + 1)
        const goesOn = at === -1 && (here === -1 || ahead.some((one) => one.matches(FOCUSABLE)))
        if (!next || (inside && (goesOn || (at !== -1 && card.current.contains(next) && all.indexOf(next) === at + (e.shiftKey ? -1 : 1))))) return
        e.preventDefault()
        next.focus()
      }
    }
    window.addEventListener('keydown', keys, true)
    return () => {
      window.removeEventListener('keydown', keys, true)
      open.current = false
      openModals.splice(openModals.indexOf(me), 1)
      const back = taken ? opener : before
      const free = nothingHasFocus()
      if (!back?.isConnected || (taken && !free)) {
        return
      }
      // With the focus in the next window already, that one takes it from here at once, and gives it back as it closes.
      if (back.tagName !== 'IFRAME' || !free) {
        back.focus()
        return
      }
      owed = back
      letEnterGo.current?.(() => {
        if (owed !== back) {
          return
        }
        owed = null
        if (back.isConnected && nothingHasFocus()) {
          back.focus()
        }
      })
    }
  }, [])
  // The second press of a double click closes nothing: the first may have shrunk the card and left the shade there.
  return (
    <div className="modal" ref={shade} onMouseDown={(e) => e.target === e.currentTarget && !(e.detail > 1) && close.current()}>
      <div className={`${variant === 'form' ? 'form-modal' : 'modal__card'} ${className ?? ''}`} role="dialog" aria-modal="true" aria-label={title} ref={card} onClickCapture={(e) => (touched.current ||= !!(e.target as Element).closest?.(DOES))} onChangeCapture={() => (touched.current = true)}>
        {variant === 'dialog' && (
          <header className="modal__head">
            <strong>{title}</strong>
            <div className="modal__actions">
              {actions}
              <button className="icon-btn icon-btn--sm" title={L('ui.modal.close')} onClick={() => close.current()}>
                <Icon name="x" size={14} />
              </button>
            </div>
          </header>
        )}
        {children}
      </div>
    </div>
  )
}
