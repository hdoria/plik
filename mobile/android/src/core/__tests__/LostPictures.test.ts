import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest'
import { Link } from '../Link'
import { LostPictures } from '../LostPictures'

/** When each picture is asked for, on a clock of the test's own. Only the server is invented. */
type Said = 'here' | 'missing'
let there: LostPictures<string>
/** What was asked for, in order, and at which second. */
let asked: [name: string, second: number][]
/** How each picture ends when asked for: brought, lost to the network, refused, or not before the test says. */
let answers: (name: string) => 'brings' | 'loses' | 'refuses' | 'holds'
let holding: { name: string; bring: () => void; lose: () => void; signal: AbortSignal | undefined }[]
let start: number

const at = (): number => Math.round((performance.now() - start) / 100) / 10
const seconds = (s: number): Promise<unknown> => vi.advanceTimersByTimeAsync(s * 1000)
const times = (name: string): number[] => asked.filter(([n]) => n === name).map(([, second]) => second)

function show(name: string) {
  const said: Said[] = []
  const picture = there.watch(
    (signal) => {
      asked.push([name, at()])
      const answer = answers(name)
      if (answer === 'brings') return Promise.resolve(name)
      if (answer === 'loses') return Promise.reject(new Link.Failure.Offline())
      if (answer === 'refuses') return Promise.reject(new Link.Failure.Refused('HTTP 404'))
      return new Promise((bring, fail) => {
        const lose = () => fail(new Link.Failure.Offline())
        signal?.addEventListener('abort', lose)
        holding.push({ name, bring: () => bring(name), lose, signal })
      })
    },
    { onHere: (came) => { expect(came).toBe(name); said.push('here') }, onMissing: () => said.push('missing') },
  )
  return { ...picture, said }
}
function shown(name: string) {
  const picture = show(name)
  picture.load()
  return picture
}

beforeEach(() => {
  vi.useFakeTimers()
  start = performance.now()
  there = new LostPictures()
  ;[asked, holding, answers] = [[], [], () => 'loses']
})
afterEach(() => {
  vi.useRealTimers()
})

describe('a picture that the network lost', () => {
  test('is asked for again, each time after a longer wait, up to a limit', async () => {
    const picture = shown('a')
    await seconds(600)
    expect(times('a')).toEqual([0, 1, 3, 7, 15, 31])
    // Said from the third of them on: until then it may only be a moment without a network.
    expect(picture.said).toEqual(['missing', 'missing', 'missing'])
  })

  test('says nothing before the third one is lost too', async () => {
    const picture = shown('a')
    await seconds(6.9)
    expect(picture.said).toEqual([])
    await seconds(0.2)
    expect(picture.said).toEqual(['missing'])
  })

  test('comes as soon as one of them brings it, and is asked for no more', async () => {
    const picture = shown('a')
    await seconds(2)
    answers = () => 'brings'
    await seconds(600)
    expect(picture.said).toEqual(['here'])
    expect(times('a')).toEqual([0, 1, 3])
  })

  test('is asked for the moment the line is back, from the first wait again, though it had been given up on', async () => {
    const picture = shown('a')
    await seconds(100)
    asked = []
    there.back()
    await seconds(600)
    expect(times('a')).toEqual([100, 101, 103, 107, 115, 131])
    answers = () => 'brings'
    there.back()
    await seconds(0)
    expect(picture.said.at(-1)).toBe('here')
  })

  test('that is on its way over the network of before is let go when the line is back', async () => {
    const picture = shown('a')
    await seconds(0.5)
    answers = () => 'holds'
    await seconds(1)
    there.back()
    await seconds(0)
    expect(holding.map((h) => h.signal?.aborted)).toEqual([true, false])
    holding[0]!.bring()
    await seconds(0)
    expect(picture.said).toEqual([])
    holding[1]!.bring()
    await seconds(0)
    expect(picture.said).toEqual(['here'])
  })

  test('is not asked for with the app out of sight, and is at once when it comes back', async () => {
    shown('a')
    await seconds(0.5)
    there.pause()
    await seconds(600)
    expect(times('a')).toEqual([0])
    there.back()
    await seconds(1.1)
    expect(times('a')).toEqual([0, 600.5, 601.5])
  })

  test('that is lost with the app out of sight waits for it too', async () => {
    answers = () => 'holds'
    shown('a')
    there.pause()
    holding[0]!.lose()
    await seconds(600)
    expect(asked).toHaveLength(1)
    there.back()
    await seconds(0)
    expect(asked).toHaveLength(2)
  })

  test('is not asked for once it left the screen', async () => {
    const picture = shown('a')
    await seconds(2)
    picture.forget()
    there.back()
    await seconds(600)
    expect(times('a')).toEqual([0, 1])
    expect(picture.said).toEqual([])
  })

  test('says nothing when it left the screen while it was on its way', async () => {
    answers = () => 'holds'
    const [first, again] = [shown('a'), shown('b')]
    holding[1]!.lose()
    await seconds(1)
    again.forget()
    first.forget()
    expect(holding[2]!.signal?.aborted).toBe(true)
    holding[0]!.bring()
    holding[2]!.bring()
    await seconds(600)
    expect([first.said, again.said, asked.length]).toEqual([[], [], 3])
  })
})

describe('a refusal', () => {
  test('is said at once, and not asked about again, not even when the line is back', async () => {
    answers = () => 'refuses'
    const picture = shown('a')
    await seconds(0)
    expect(picture.said).toEqual(['missing'])
    there.back()
    await seconds(600)
    expect(times('a')).toEqual([0])
  })

  test('that comes after the network lost it ends the wait too', async () => {
    const picture = shown('a')
    await seconds(0.5)
    answers = () => 'refuses'
    await seconds(600)
    expect(times('a')).toEqual([0, 1])
    expect(picture.said).toEqual(['missing'])
  })

  test.each([
    ['a sign-in that is over', new Link.Failure.SignedOut()],
    ['a file that is no picture', new Error('not a picture')],
  ])('is what this is too: %s', async (_, why) => {
    const said: Said[] = []
    let times = 0
    there.watch(() => { times += 1; return Promise.reject(why) }, { onHere: () => said.push('here'), onMissing: () => said.push('missing') }).load()
    await seconds(600)
    expect([times, said]).toEqual([1, ['missing']])
  })
})

describe('many pictures', () => {
  const names = Array.from({ length: 20 }, (_, i) => `p${i}`)

  test('that come on screen together are asked for three at a time', async () => {
    answers = () => 'holds'
    for (const name of names) shown(name)
    await seconds(600)
    expect(holding.map((h) => h.name)).toEqual(['p0', 'p1', 'p2'])
    holding[1]!.bring()
    holding[0]!.lose()
    await seconds(0)
    expect(holding.map((h) => h.name)).toEqual(['p0', 'p1', 'p2', 'p3', 'p4'])
  })

  test('that leave the screen together are let go, and nothing is asked for in their place', async () => {
    const lost = names.map(shown)
    await seconds(0)
    expect(asked).toHaveLength(20)
    answers = () => 'holds'
    await seconds(1)
    const fresh = names.map((name) => shown(`n${name}`))
    expect(holding.map((h) => h.name)).toEqual(['p0', 'np0', 'np1', 'np2'])
    for (const picture of [...lost, ...fresh]) picture.forget()
    await seconds(600)
    expect(asked).toHaveLength(24)
    expect(holding.map((h) => h.signal?.aborted)).toEqual([true, true, true, true])
  })

  test('lost together are asked for one at a time', async () => {
    for (const name of names) shown(name)
    await seconds(0)
    answers = () => 'holds'
    await seconds(600)
    expect(holding.map((h) => h.name)).toEqual(['p0'])
    for (let i = 0; i < names.length; i++) {
      expect(holding).toHaveLength(i + 1)
      holding[i]!.bring()
      await seconds(0)
    }
    expect(holding.map((h) => h.name)).toEqual(names)
  })

  test('go on one at a time when another is lost meanwhile', async () => {
    shown('a')
    await seconds(0)
    answers = (name) => (name === 'a' ? 'holds' : 'loses')
    await seconds(1)
    shown('b')
    await seconds(600)
    expect([holding.length, times('b')]).toEqual([1, [1]])
    holding[0]!.bring()
    await seconds(0)
    expect(times('b')).toEqual([1, 601])
  })

  test('wait together: the one that doesn’t come speaks for the others', async () => {
    for (const name of names) shown(name)
    await seconds(0)
    asked = []
    await seconds(600)
    expect(asked.map(([, second]) => second)).toEqual([1, 3, 7, 15, 31])
    // Each goes behind the others, so that one the server fails on doesn't hold them.
    expect(new Set(asked.map(([name]) => name)).size).toBe(5)
  })
})

describe('the person asking', () => {
  test('goes before all the others, and cuts the one on its way', async () => {
    const [a, b] = [shown('a'), shown('b')]
    await seconds(0.5)
    answers = () => 'holds'
    await seconds(0.6)
    expect(holding.map((h) => h.name)).toEqual(['a'])
    b.ask()
    await seconds(0)
    expect(holding.map((h) => [h.name, h.signal?.aborted])).toEqual([['a', true], ['b', false]])
    holding[1]!.bring()
    await seconds(0)
    // The one that was cut is asked for right after, and didn't lose a turn.
    expect(holding[2]!.name).toBe('a')
    holding[2]!.bring()
    await seconds(0)
    expect([a.said, b.said]).toEqual([['here'], ['here']])
  })

  test('hears at once that it didn’t come, and it goes on being asked for', async () => {
    const picture = shown('a')
    await seconds(100)
    picture.said.length = 0
    asked = []
    picture.ask()
    await seconds(0)
    expect(picture.said).toEqual(['missing'])
    expect(times('a')).toEqual([100])
  })

  test('hears it at once of one that was refused before, too', async () => {
    answers = () => 'refuses'
    const picture = shown('a')
    await seconds(0)
    answers = () => 'loses'
    picture.ask()
    await seconds(0)
    expect(picture.said).toEqual(['missing', 'missing'])
  })

  test('is what brings one that was refused', async () => {
    answers = () => 'refuses'
    const picture = shown('a')
    await seconds(0)
    picture.ask()
    await seconds(600)
    expect(picture.said).toEqual(['missing', 'missing'])
    expect(times('a')).toHaveLength(2)
    answers = () => 'brings'
    picture.ask()
    await seconds(0)
    expect(picture.said.at(-1)).toBe('here')
  })
})
