import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest'
import { OneWrite } from '../OneWrite'

let writes: number
let copy: OneWrite
beforeEach(() => {
  vi.useFakeTimers()
  writes = 0
  copy = new OneWrite(() => { writes++ }, 500)
})
afterEach(() => vi.useRealTimers())

describe('what is asked to be written', () => {
  test('several times in a row is written once, and the ones that keep coming do not put it off', () => {
    for (let i = 0; i < 4; i++) {
      copy.soon()
      vi.advanceTimersByTime(200)
    }
    expect(writes).toBe(1)
    vi.advanceTimersByTime(5000)
    expect(writes).toBe(2) // the one asked for after the first write
  })

  test('is written at once as the app goes, and not again; with nothing asked, nothing is', () => {
    copy.now()
    expect(writes).toBe(0)
    copy.soon()
    copy.now()
    vi.advanceTimersByTime(5000)
    expect(writes).toBe(1)
  })

  test('is not written when another write took its place, and may be asked for again', () => {
    copy.soon()
    copy.drop()
    vi.advanceTimersByTime(5000)
    expect(writes).toBe(0)
    copy.soon()
    vi.advanceTimersByTime(500)
    expect(writes).toBe(1)
  })
})
