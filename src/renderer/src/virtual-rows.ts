import { useCallback, useLayoutEffect, useRef, useState, type RefObject } from 'react'

// The scrollbar covers all loaded rows, even while only the tail is mounted.
// A thread, a saved place or a jump needs the regular window immediately.
const OPENING = 16
const SIZE = 48
const BUFFER = 12
const ESTIMATE = 112

export function rowRange(count: number, start: number, center: number, size = SIZE) {
  if (count - start <= Math.max(64, size)) return { from: start, to: count }
  const from = Math.max(start, Math.min(count - size, center < 0 ? count : center - size / 2))
  // Keep a small tail mounted until it is worth replacing with a spacer.
  const to = from + size
  return { from, to: count - to <= BUFFER ? count : to }
}

export function useVirtualRows(
  ref: RefObject<HTMLDivElement | null>,
  keys: string[],
  progressive: boolean,
  focus: string | undefined,
  token: number | undefined,
  saved: string | undefined,
  follow: RefObject<boolean>,
) {
  const heights = useRef(new Map<string, number>())
  const pin = useRef<{ id: string; top: number } | null>(null)
  const [place, move] = useState(() => ({
    focus, token, saved, id: focus ?? saved,
    ...(progressive && keys.length > OPENING ? { opening: keys.at(-OPENING) } : {}),
  }))
  // Keep the opening stable through arrivals, but always include the latest rows after reordering.
  const position = progressive && place.opening !== undefined ? keys.indexOf(place.opening) : 0
  const start = Math.max(0, Math.min(position, keys.length - OPENING))
  const jump = focus !== undefined && (focus !== place.focus || token !== place.token)
  // The place to go back to turned out to be another row (return-place.ts): there, unless a message is being shown.
  const other = saved !== place.saved
  const kept = other && focus === undefined ? saved : place.id
  const id = jump ? focus : kept
  const center = id ? keys.indexOf(id) : -1
  const [capacity, setCapacity] = useState({ size: SIZE, height: 0 })
  const { size } = capacity
  const { from, to } = rowRange(keys.length, start, center, size)
  const first = keys[from]
  const last = keys[to - 1]
  const space = (a: number, b: number): number => {
    let n = 0
    for (let i = a; i < b; i++) n += heights.current.get(keys[i]!) ?? ESTIMATE
    return n
  }
  const top = start * ESTIMATE + space(start, from)
  const bottom = space(to, keys.length)
  // The spacer follows the list padding and, in a thread, the original message.
  // Its height alone does not say where the first mounted row begins.
  const topSpacer = useRef<HTMLDivElement>(null)
  const rowsStart = useCallback((el: HTMLDivElement): number => {
    const box = topSpacer.current?.getBoundingClientRect()
    if (!box || !box.height) {
      return top
    }
    return el.scrollTop + box.bottom - el.getBoundingClientRect().top - el.clientTop
  }, [top])
  const tailCenter = start === 0 && from > 0 && bottom === 0 ? keys[from + size / 2] : undefined
  useLayoutEffect(() => {
    const el = ref.current
    // Short rows can leave part of the initial spacer on screen. Fill it before paint.
    const short = start > 0 && el !== null && el.scrollHeight - el.clientHeight <= rowsStart(el)
    // After a prepend, an arrival can precede the scroll event for the restored position.
    const hold = !follow.current && tailCenter !== undefined && id !== tailCenter
    if (jump || other || focus !== place.focus || short || hold || (!progressive && place.opening !== undefined)) {
      move({ focus, token, saved, id: hold ? tailCenter : id })
    }
  }, [jump, other, id, focus, token, saved, place.focus, place.opening, progressive, ref, start, rowsStart, follow, tailCenter])
  useLayoutEffect(() => {
    const el = ref.current
    const was = pin.current
    pin.current = null
    if (!el || !was || follow.current) return
    const row = el.querySelector<HTMLElement>(`:scope > [data-id="${CSS.escape(was.id)}"]`)
    if (row) el.scrollTop += row.getBoundingClientRect().top - was.top
  }, [first, last, ref, follow])

  // The last window can be shorter than the viewport even after the opening is gone.
  // Grow until the rows fill it or the page loader can see the start of the list.
  const fit = useCallback((el: HTMLDivElement): void => {
    const viewport = el.clientHeight
    if (viewport === 0) {
      return
    }
    const above = rowsStart(el)
    const remaining = el.scrollHeight - viewport
    if (!follow.current) {
      // Keep a visible row fixed when a resize or a prepend exposes either spacer.
      const exposed = (top > 0 && el.scrollTop < above) || (bottom > 0 && remaining - el.scrollTop < bottom)
      if (start > 0 || !exposed || remaining - above - bottom >= 2 * viewport) {
        return
      }
      const edge = el.getBoundingClientRect().top
      const rows = [...el.querySelectorAll<HTMLElement>(':scope > [data-id]')]
      const row = rows.find((item) => item.getBoundingClientRect().bottom > edge)
      if (row?.dataset.id !== undefined && row.getBoundingClientRect().top < edge + viewport) {
        pin.current = { id: row.dataset.id, top: row.getBoundingClientRect().top }
        setCapacity({ size: size * 2, height: viewport })
      }
      return
    }
    if (bottom > 0) {
      return
    }
    if (top > 0 && remaining <= above) {
      if (start > 0) {
        move({ focus, token, saved, id: undefined })
      } else {
        setCapacity({ size: size * 2, height: viewport })
      }
    } else if (viewport < capacity.height) {
      setCapacity({ size: SIZE, height: 0 })
    }
  }, [bottom, top, rowsStart, start, focus, token, saved, size, capacity.height, move, setCapacity, follow])

  const track = (el: HTMLDivElement): void => {
    if (!start && keys.length < 32) return
    const above = rowsStart(el)
    if (follow.current) {
      // A resize can expose the spacer while the reader is still at the end.
      if (place.id !== undefined || (start > 0 && el.scrollTop <= above)) {
        move({ focus, token, saved, id: undefined })
      }
      return
    }
    // A drag to the beginning crosses even rows whose measured heights differ from the estimate.
    if (el.scrollTop === 0 && above > el.clientHeight) {
      move({ focus, token, saved, id: keys[0] })
      return
    }
    const remaining = el.scrollHeight - el.scrollTop - el.clientHeight
    // Rows in the extra tail can become a spacer on the next arrival. Track the
    // reader against the regular window edge even while those rows are mounted.
    const extended = from > 0 && to - from > size
    if (!extended && el.scrollTop > above + 1100 && (remaining > bottom + 1100 || !bottom)) {
      // Reading near the tail, including just after a short page grew: keep the
      // window on these rows. A new arrival must not evict the first measured row.
      if (tailCenter !== undefined && id !== tailCenter) {
        move({ focus, token, saved, id: tailCenter })
      }
      return
    }
    const rows = Array.from(el.querySelectorAll<HTMLElement>(':scope > [data-id]'))
    const boundary = el.getBoundingClientRect().top
    const boxes = rows.map((r) => r.getBoundingClientRect())
    const index = boxes.findIndex((box) => box.bottom >= boundary)
    // Dragging the scrollbar thumb can cross the entire overscan region in a single frame.
    if (index < 0 || (index === 0 && boxes[0]!.top > boundary + el.clientHeight)) {
      const next =
        index < 0
          ? Math.min(keys.length - 1, to + Math.floor((bottom - remaining) / ESTIMATE))
          : Math.max(0, from - Math.ceil((above - el.scrollTop) / ESTIMATE))
      if (keys[next] !== place.id) move({ focus, token, saved, id: keys[next] })
      return
    }
    // Keep a centered jump mounted while all the drawn rows fit inside the viewport.
    if (start === 0 && index === 0 && (boxes[0]?.top ?? -Infinity) >= boundary && (boxes.at(-1)?.bottom ?? Infinity) <= boundary + el.clientHeight) {
      return
    }
    const row = rows[index]!
    const key = row.dataset.id!
    const at = keys.indexOf(key)
    if (at < 0 || (at - from >= BUFFER && Math.min(to, from + size) - at >= BUFFER) || (from === 0 && at < BUFFER && place.id !== undefined && center < BUFFER)) return
    const target = rowRange(keys.length, 0, at, size)
    if (target.from === from && target.to === to && key === place.id) return
    // Include sibling thread previews and margins in the row they belong to.
    rows.forEach((r, i) => {
      const box = boxes[i]!
      const height = (boxes[i + 1]?.top ?? box.bottom) - box.top
      if (height > 0) heights.current.set(r.dataset.id!, height)
    })
    if (target.from !== from) pin.current = { id: key, top: boxes[index]!.top }
    const anchor = target.from > 0 && target.to === keys.length ? keys[target.from + size / 2] : key
    move({ focus, token, saved, id: anchor })
  }
  return { from, to, top, topSpacer, bottom, fit, track }
}
