import { useEffect, useLayoutEffect, useRef, useState, type ReactNode } from 'react'
import { L } from '../../../shared/lang'
import type { UsageWindow } from '../../../shared/usage-actions'
import { followEnter, followSpace } from '../held-enter'
import { giveKeyboardBack } from '../keep-keyboard'
import { openedWindow } from '../usage'
import { Icon } from './ui'

// Open windows, newest last: Esc and Tab belong to the one on top only. `back`: once closed, where it gave the keyboard back;
// until then, in one that may stay open (`mayClose`), what takes it when a question over it leaves it nowhere.
interface OpenWindow {
  back?: HTMLElement
}
const openModals: OpenWindow[] = []
// What does something in a window, unlike a way out of it: the main button, a switch, a choice.
const DOES = '.btn--primary, .btn--danger, [type="submit"], [role="switch"], [role="radio"], [role="checkbox"], [aria-pressed], [data-use]'
const FOCUSABLE = 'button:not([disabled], [tabindex="-1"]), [href], input:not([disabled]), select:not([disabled]), textarea:not([disabled]), [tabindex]:not([tabindex="-1"])'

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

// Esc, for the window on top. Still held down since it closed a menu in it or a window over it, it closes nothing more;
// nor does it as it gives up on a character being composed. Neither is for what's behind the window.
function hearEsc(e: KeyboardEvent, close: () => void): void {
  const isNew = !e.repeat && !e.isComposing
  // With a select's menu open, it closes just the menu (it's in a portal, outside the card).
  // …and the same for an open level's menu (AccessPill), which closes itself.
  if (isNew && e.target instanceof Element && e.target.closest('.select__menu, .pill-pick.is-open')) {
    return
  }
  e.stopImmediatePropagation()
  if (!e.isComposing) {
    e.preventDefault()
  }
  if (isNew) {
    close()
  }
}

// Where the keyboard goes back to as a window closes: to what had it before. When that went away with the window whose
// place this one took, to where that one would have given it back. `below`: the window on top as this one came. While it is
// open it has no `back`, or one inside it: then this one was over it, and took no place.
function backFrom(before: Element | null, below: OpenWindow | undefined): HTMLElement | undefined {
  const from = before as HTMLElement | null
  return from?.isConnected && from !== document.body ? from : below?.back
}

// For what is over the page as a window is, and isn't one: the search ("Go to") and the wiki's. It has the keyboard, in
// `field`, and gives it back. Wherever the keyboard is, Esc closes it and goes no further. A window that opened over it
// since is on top, and has its own. Returns what to call as it closes.
export function takeKeyboard(field: HTMLElement | null, close: () => void): () => void {
  const me: OpenWindow = {}
  const below = openModals.at(-1)
  const before = document.activeElement
  const onKey = (e: KeyboardEvent): void => {
    if (e.key === 'Escape' && openModals.at(-1) === me) {
      hearEsc(e, close)
    }
  }
  openModals.push(me)
  window.addEventListener('keydown', onKey, true)
  field?.focus()
  return () => {
    window.removeEventListener('keydown', onKey, true)
    openModals.splice(openModals.indexOf(me), 1)
    me.back = backFrom(before, below)
    if (me.back) {
      giveKeyboardBack(me.back, { preventScroll: true })
    }
  }
}

// What has Esc for itself where it opens over a menu: a window, the bell's list, an agent's card.
const layersOpen = (): Element[] => [...document.querySelectorAll('.modal, [aria-modal="true"], .notices, .agent-card')]

// For an open menu: Esc closes just the menu, wherever the keyboard is, and what is behind it doesn't hear the key.
// Captured, as the page's own keys are heard in the order they were set, and they are set again each time it is drawn.
// Not with one of the above that opened over the menu since: Esc is that one's. Nor the Esc that only gives up on a character being
// composed: a menu may leave the keyboard in a field, and it is the field's. Returns what to call as the menu closes.
export function takeEsc(close: () => void): () => void {
  const before = new Set(layersOpen())
  const onKey = (e: KeyboardEvent): void => {
    if (e.key === 'Escape' && !e.isComposing && layersOpen().every((one) => before.has(one))) {
      hearEsc(e, close)
    }
  }
  window.addEventListener('keydown', onKey, true)
  return () => {
    window.removeEventListener('keydown', onKey, true)
  }
}

// `className`: a card of another size (the news after an update). `variant: 'form'`: a form
// that draws its own heading (a routine, a skill). `actions`: buttons beside the close one. `usage`: which
// window it is, for the usage data (usage.ts), which also hears whether anything in it was used. The windows
// only PopOS has say none: its PostgreSQL server keeps no usage data. `onClosing`: at the press that closes
// it, where `onClose` comes once it has faded. `mayClose`: asked at that press, before both; `false` leaves it open.
export function Modal({ usage, title, mayClose, onClose, onClosing, children, className, variant = 'dialog', actions }: {
  usage?: UsageWindow
  title: string
  mayClose?: () => boolean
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
    if (mayClose?.() === false) {
      return
    }
    onClosing?.()
    closeAnimated(shade.current, () => open.current && onClose())
  }
  // What had the focus before a field inside took it (autoFocus runs before the effect below), and the window on top, whose
  // place this one may take.
  const [came] = useState(() => ({ below: openModals.at(-1), opener: typeof document === 'undefined' ? null : document.activeElement }))
  useEffect(() => {
    if (!usage) return
    const closed = openedWindow(usage)
    return () => closed(touched.current)
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [])
  // As the window gets to the page, with the focus: when it opens once the server answers, the browser may draw it before
  // the effect below runs, and an Enter or a Space still held down would act meanwhile.
  useLayoutEffect(followEnter, [])
  useLayoutEffect(followSpace, [])
  useEffect(() => {
    const me: OpenWindow = mayClose ? { back: card.current?.querySelector<HTMLElement>(FOCUSABLE) ?? undefined } : {}
    open.current = true
    openModals.push(me)
    const before = document.activeElement
    const taken = !!card.current?.contains(before)
    if (!taken) card.current?.querySelector<HTMLElement>(FOCUSABLE)?.focus()
    // Captured before the page's own keys, so an Esc here doesn't also close what's behind.
    const keys = (e: KeyboardEvent): void => {
      if (openModals[openModals.length - 1] !== me) return
      if (e.key === 'Escape') {
        hearEsc(e, close.current)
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
      me.back = backFrom(taken ? came.opener : before, came.below)
      // What took the place of this one may have the keyboard by now, in a field of its own: it stays there. Not in the
      // window this one was over, where a click on the words of this one leaves it on what is around both.
      const here = document.activeElement
      const there = here?.closest('.modal')
      const stays = taken ? here && here !== document.body : there && !there.contains(me.back ?? null)
      if (!stays && me.back) {
        giveKeyboardBack(me.back)
      }
    }
  }, [])
  // The second press of a double click closes nothing: the first may have shrunk the card and left the shade there. Where it
  // may stay open, the press leaves the keyboard alone: the browser would take it off the question that this brings.
  return (
    <div className="modal" ref={shade} onMouseDown={(e) => e.target === e.currentTarget && (mayClose && e.preventDefault(), !(e.detail > 1)) && close.current()}>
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
