import type { ReactElement, ReactNode } from 'react'

/**
 * A screen without a phone: its components run as functions, each piece of React Native (and whatever else a test puts a
 * name in place of) is only its name, and what they keep stays from one drawing to the next. Put `hooks` in place of React's.
 */
let kept = new Map<string, unknown[]>()
let own: unknown[] = []
let next = 0
let changed = false
let effects: (() => void)[] = []

const slot = (first: () => unknown): [unknown[], number] => {
  const at = next++
  if (!(at in own)) own[at] = first()
  return [own, at]
}
export const hooks = {
  useState: (first: unknown) => {
    const [mine, at] = slot(() => (typeof first === 'function' ? (first as () => unknown)() : first))
    const set = (value: unknown): void => {
      const now = typeof value === 'function' ? (value as (was: unknown) => unknown)(mine[at]) : value
      changed ||= now !== mine[at]
      mine[at] = now
    }
    return [mine[at], set]
  },
  useRef: (first: unknown) => {
    const [mine, at] = slot(() => ({ current: first }))
    return mine[at]
  },
  /** Runs once the screen is drawn, and again when what it depends on changes. Nothing is cleaned up. */
  useEffect: (run: () => unknown, on?: unknown[]) => {
    const [mine, at] = slot(() => null)
    const last = mine[at] as unknown[] | null
    if (last !== null && on?.every((x, n) => Object.is(x, last[n]))) return
    mine[at] = on ?? []
    effects.push(() => void run())
  },
}

/** A piece on screen and what it is inside of, in reading order. */
export interface Piece {
  readonly type: string
  readonly props: Record<string, any>
  readonly within: readonly Piece[]
}

function draw(node: ReactNode, path: string, within: readonly Piece[], seen: Set<string>): Piece[] {
  if (Array.isArray(node)) return node.flatMap((n: ReactNode, i) => draw(n, `${path}/${(n as ReactElement | null)?.key ?? i}`, within, seen))
  if (node === null || typeof node !== 'object') return []
  const { type, props, key } = node as ReactElement<Record<string, any>>
  if (typeof type === 'function') {
    const here = `${path}<${type.name}:${key ?? ''}>`
    seen.add(here)
    own = kept.get(here) ?? []
    kept.set(here, own)
    next = 0
    return draw((type as (p: unknown) => ReactNode)(props), here, within, seen)
  }
  const piece: Piece = { type: typeof type === 'string' ? type : '', props, within }
  return [piece, ...draw(props.children as ReactNode, `${path}<${piece.type}>`, [...within, piece], seen)]
}

/** What is on screen once it settles. */
export function onScreen(screen: ReactNode): Piece[] {
  for (let drawings = 0; drawings < 20; drawings++) {
    changed = false
    effects = []
    const seen = new Set<string>()
    const pieces = draw(screen, '', [], seen)
    // What left the screen starts over if it comes back.
    for (const path of kept.keys()) if (!seen.has(path)) kept.delete(path)
    for (const run of effects) run()
    if (!changed) return pieces
  }
  throw new Error('The screen never settles')
}

export function clearScreen(): void {
  kept = new Map()
}
