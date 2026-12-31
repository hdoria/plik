import { createHash } from 'node:crypto'
// Here from the start, so that the disk is the same one each time the app opens.
import 'expo-file-system'
import { createElement } from 'react'
import { beforeEach, expect, test, vi } from 'vitest'
import { File, disk } from '../../app/__tests__/phone'
import type { Agent } from '../../core/Models'
import { clearScreen, drawsAgain, hooks, onScreen } from '../../screens/__tests__/onScreen'

/** An agent's drawing, from the page that makes it to the phone's disk and the screen. Only the phone is invented. */
const phone = vi.hoisted(() => ({
  follow: (_: () => void): unknown => null,
  webView: (_: unknown): null => null,
}))
vi.mock('react', async (original) => ({
  ...(await original<object>()),
  ...(await import('../../screens/__tests__/onScreen')).hooks,
  useSyncExternalStore: (follow: typeof phone.follow, now: () => unknown) => {
    phone.follow = follow
    return now()
  },
}))
vi.mock('react-native', () => ({ View: 'View' }))
vi.mock('react-native-webview', () => ({ WebView: (props: unknown) => phone.webView(props) }))
vi.mock('expo-crypto', () => ({
  CryptoDigestAlgorithm: { SHA256: 'sha256' },
  digestStringAsync: async (how: string, text: string) => createHash(how).update(text).digest('hex'),
}))
vi.mock('expo-file-system', () => import('../../app/__tests__/phone'))
vi.mock('expo-image', () => ({ Image: 'Image' }))
vi.mock('../Components', () => ({ agentHex: () => '#2f6fde' }))

const DRAWING = 'iVBORw0KGgoAAAANSUhEUg'
const HALF = 'iVBORw0'
const agent = { avatar: { face: 'round' } } as unknown as Agent
const other = { avatar: { face: 'square' } } as unknown as Agent
const third = { avatar: { face: 'long' } } as unknown as Agent

/** A page, from when it's put on the screen. Another key is another page, and one that ended does nothing else. */
class Page {
  /** The drawings it was asked for and hasn't answered, by the name each is kept under. */
  asked: string[] = []
  loaded = false
  ended = false
  constructor(public props: PageProps) {}
  load(): void {
    this.loaded = true
    this.props.onLoadEnd?.()
  }
  answer(key: string, drawing: string | null): void {
    this.asked = this.asked.filter((k) => k !== key)
    this.props.onMessage?.({ nativeEvent: { data: JSON.stringify({ k: key, u: drawing && `data:image/png;base64,${drawing}` }) } })
  }
  /** The system ends it, and tells the app. */
  end(): void {
    this.ended = true
    this.props.onRenderProcessGone?.()
    if (drawsAgain()) look()
  }
}
interface PageProps {
  ref: { current: unknown }
  source: { html: string }
  onLoadEnd?: () => void
  onMessage?: (e: { nativeEvent: { data: string } }) => void
  onRenderProcessGone?: () => void
}

/** Every page since the app opened, and the ones on the screen. */
let pages: Page[]
let there: Set<Page>
/** What a page does once it's on the screen, and with each drawing it's asked for. */
let starts: (page: Page) => void
let draws: (page: Page, key: string) => void
/** The drawings the pages were asked for, by the name each is kept under. */
let drawn: string[]
/** What the picture had each time the screen was told to draw again. */
let seen: (string | undefined)[]
/** Where the picture on the screen comes from: the first agent's. */
let from: string | undefined
/** The pictures on the screen. */
let pictures: { source: { uri: string }; onError: () => void }[]
let look: () => void

const has = (address: string | undefined): string | undefined =>
  address?.startsWith('data:') ? address.split(',')[1] : disk.get(address?.replace('file:///', '') ?? '')

phone.webView = (given) => {
  const props = given as PageProps
  const mine = hooks.useRef(null) as { current: Page | null }
  const page = (mine.current ??= new Page(props))
  page.props = props
  hooks.useEffect(() => {
    pages.push(page)
    there.add(page)
    props.ref.current = {
      injectJavaScript: (script: string) => {
        const key = /__done\("(\w+)"/.exec(script)?.[1]
        // One that hasn't loaded has nothing to draw with, and says nothing.
        if (key === undefined || !page.loaded || page.ended) return
        drawn.push(key)
        page.asked.push(key)
        setImmediate(() => {
          if (!page.ended) draws(page, key)
        })
      },
    }
    setImmediate(() => starts(page))
    return () => {
      there.delete(page)
      props.ref.current = null
    }
  }, [])
  return null
}

/** Opens the app on what the phone has, with these on the screen. */
async function starting(...agents: ({ agent: Agent } & Record<string, unknown>)[]): Promise<void> {
  vi.resetModules()
  clearScreen()
  drawn = []
  seen = []
  pages = []
  there = new Set()
  const { AvatarArtHost, DrawnAgent, StillAvatar } = await import('../Avatars')
  shown = agents
  toldWhileDrawing = false
  let drawing = false
  look = () => {
    drawing = true
    const pieces = onScreen([
      host && createElement(AvatarArtHost, { key: 'page' }),
      ...shown.map((props, i) => createElement(DrawnAgent, { key: `agent ${i}`, ...props })),
      picking && createElement(StillAvatar, { key: 'choice', definition: other.avatar!, color: '#2f6fde', coming: createElement('Waits') }),
    ])
    drawing = false
    waits = pieces.some((p) => p.type === 'Waits')
    pictures = pieces.filter((p) => p.type === 'Image').map((p) => p.props as unknown as (typeof pictures)[number])
    from = pictures[0]?.source.uri
  }
  look()
  phone.follow(() => {
    toldWhileDrawing ||= drawing
    look()
    seen.push(has(from))
  })
}
/** Who is on the screen, and whether what holds the page is. */
let shown: Parameters<typeof starting>
let host: boolean
/** A character to choose is on the screen, and it waits for its picture. */
let picking: boolean
let waits: boolean
/** A view was told to draw again in the middle of a drawing, which React refuses. */
let toldWhileDrawing: boolean

/** Opens the app on what the phone has, with the agent on the screen, until its drawing shows. */
async function opens(): Promise<void> {
  await starting({ agent })
  await vi.waitFor(() => expect(seen).not.toStrictEqual([]))
}

/** Long enough for all the app and the pages have to do, unless it never ends. */
async function settled(): Promise<void> {
  for (let i = 0; i < 100; i++) await new Promise((done) => setImmediate(done))
}

beforeEach(() => {
  vi.restoreAllMocks()
  disk.clear()
  host = true
  picking = false
  phone.follow = () => {
    throw new Error('nothing on the screen would draw again')
  }
  starts = (page) => page.load()
  draws = (page, key) => page.answer(key, DRAWING)
})

test('is used from its file once the file is whole, and is there the next time the app opens', async () => {
  const write = vi.spyOn(File.prototype, 'writeSync')
  await opens()
  // The disk here keeps what it's given: that it goes as a picture, and not as text, only shows in how it's asked.
  expect(write.mock.calls).toStrictEqual([[DRAWING, { encoding: 'base64' }]])
  expect(seen).toStrictEqual([DRAWING])
  expect(from).toMatch(/^file:/)
  expect([...disk.values()]).toStrictEqual([DRAWING])
  await opens()
  expect(drawn).toStrictEqual([])
  expect(seen).toStrictEqual([DRAWING])
})

test.each(['writeSync', 'moveSync'] as const)('shows from memory when %s fails, and leaves nothing on the phone', async (step) => {
  vi.spyOn(File.prototype, step).mockImplementation(function (this: File, what: string | File) {
    disk.set(what instanceof File ? what.path : this.path, HALF)
    throw new Error('no room')
  })
  await opens()
  expect(seen).toStrictEqual([DRAWING])
  expect(from).toMatch(/^data:/)
  expect([...disk]).toStrictEqual([])
  // With room again, it's kept.
  vi.restoreAllMocks()
  await opens()
  expect(drawn).toHaveLength(1)
  expect([...disk.values()]).toStrictEqual([DRAWING])
})

test('one the app closed in the middle of writing is drawn again', async () => {
  let cut = new Map<string, string>()
  vi.spyOn(File.prototype, 'writeSync').mockImplementation(function (this: File, value: string) {
    disk.set(this.path, HALF)
    cut = new Map(disk)
    disk.set(this.path, value)
  })
  await opens()
  await vi.waitFor(() => expect([...cut.values()]).toStrictEqual([HALF]))
  disk.clear()
  for (const [path, had] of cut) disk.set(path, had)
  await opens()
  expect(drawn).toHaveLength(1)
  expect(seen).toStrictEqual([DRAWING])
  expect([...disk.values()]).toStrictEqual([DRAWING])
})

test('one that a version before left cut short is drawn again, and goes', async () => {
  await opens()
  disk.clear()
  disk.set(`cache/avatars/${drawn[0]}.png`, HALF)
  disk.set('cache/avatars/another.png', HALF)
  await opens()
  expect(drawn).toHaveLength(1)
  expect(seen).toStrictEqual([DRAWING])
  expect([...disk.values()]).toStrictEqual([DRAWING])
})

test('one the system ended the page of is asked of another, and shows with no one touching the screen', async () => {
  starts = (page) => {
    // That the page before loaded is only heard of now.
    if (page === pages[1]) pages[0]!.load()
    page.load()
  }
  draws = (page, key) => {
    if (page === pages[0]) return page.end()
    // What the page before had sent comes only now.
    pages[0]!.answer(key, HALF)
    page.answer(key, DRAWING)
  }
  await opens()
  await vi.waitFor(() => expect(has(from)).toBe(DRAWING))
  expect(pages).toHaveLength(2)
  expect([...there]).toStrictEqual([pages[1]])
  expect(drawn).toHaveLength(2)
  expect([...disk.values()]).toStrictEqual([DRAWING])
})

test('a page the system ended with nothing to draw leaves the screen, and the next drawing gets another', async () => {
  await opens()
  pages[0]!.end()
  await settled()
  expect([...there]).toStrictEqual([])
  expect(has(from)).toBe(DRAWING)
  shown = [{ agent: other }]
  look()
  expect(from).toBeUndefined()
  await vi.waitFor(() => expect(has(from)).toBe(DRAWING))
  expect(pages).toHaveLength(2)
})

test('one that two pages in a row ended on shows from the third', async () => {
  draws = (page, key) => (pages.length < 3 ? page.end() : page.answer(key, DRAWING))
  await starting({ agent })
  await vi.waitFor(() => expect(has(from)).toBe(DRAWING))
  expect(pages).toHaveLength(3)
})

test('one that ends every page is asked for three times, and takes no other with it', async () => {
  let bad = ''
  draws = (page, key) => {
    bad ||= key
    if (key === bad) page.end()
    else page.answer(key, DRAWING)
  }
  await starting({ agent }, { agent: other }, { agent: third })
  await settled()
  expect(drawn.filter((key) => key === bad)).toHaveLength(3)
  expect(pictures.map((p) => has(p.source.uri))).toStrictEqual([DRAWING, DRAWING])
  // Whoever draws the screen again doesn't start it over.
  const before = pages.length
  look()
  await settled()
  expect(pages).toHaveLength(before)
  expect(drawn.filter((key) => key === bad)).toHaveLength(3)
})

test('pages that end before they load stop at the third, until something else is to be drawn', async () => {
  starts = (page) => page.end()
  await starting({ agent })
  await settled()
  look()
  await settled()
  expect(pages).toHaveLength(3)
  expect([...there]).toStrictEqual([])
  starts = (page) => page.load()
  shown = [{ agent: other }]
  look()
  await vi.waitFor(() => expect(has(from)).toBe(DRAWING))
  expect(pages).toHaveLength(4)
})

test('the ones left when pages stop loading are not waited for without end', async () => {
  // The second page is asked for one of the two, and those after it end before they load.
  starts = (page) => (pages.length < 3 ? page.load() : page.end())
  draws = (page) => page.end()
  await starting({ agent }, { agent: other })
  await settled()
  expect(pages).toHaveLength(4)
  expect([...there]).toStrictEqual([])
})

test('one the app left the screen in the middle of shows when it comes back', async () => {
  draws = () => {}
  await starting({ agent })
  await vi.waitFor(() => expect(drawn).toHaveLength(1))
  host = false
  shown = [{ agent }, { agent: other }]
  look()
  await settled()
  // No one asks a page that left.
  expect(drawn).toHaveLength(1)
  draws = (page, key) => page.answer(key, DRAWING)
  host = true
  look()
  await vi.waitFor(() => expect(pictures.map((p) => has(p.source.uri))).toStrictEqual([DRAWING, DRAWING]))
})

test.each([true, false])('one whose file the system cleared is drawn again once, and shows from memory (room on the phone: %s)', async (room) => {
  await opens()
  disk.clear()
  if (!room) {
    vi.spyOn(File.prototype, 'writeSync').mockImplementation(() => {
      throw new Error('no room')
    })
  }
  const old = pictures[0]!
  old.onError()
  await vi.waitFor(() => expect(has(from)).toBe(DRAWING))
  expect(from).toMatch(/^data:/)
  expect(drawn).toHaveLength(2)
  // For the next time the app opens.
  expect([...disk.values()]).toStrictEqual(room ? [DRAWING] : [])
  // Another view of the same one says it later, and so does the new picture: no one asks again.
  old.onError()
  pictures[0]!.onError()
  await settled()
  expect(has(from)).toBe(DRAWING)
  expect(drawn).toHaveLength(2)
})

test('one whose file and page are both gone comes back too', async () => {
  await opens()
  pages[0]!.end()
  disk.clear()
  pictures[0]!.onError()
  await vi.waitFor(() => expect(has(from)).toBe(DRAWING))
  expect(pages).toHaveLength(2)
  expect(toldWhileDrawing).toBe(false)
})

test('a character to choose shows that it waits, until its picture comes', async () => {
  picking = true
  host = false
  await starting()
  expect(waits).toBe(true)
  host = true
  look()
  await vi.waitFor(() => expect(has(from)).toBe(DRAWING))
  expect(waits).toBe(false)
})

test('one whose file is there and can not be shown is drawn again in its place', async () => {
  await opens()
  const [path] = [...disk.keys()]
  disk.set(path!, HALF)
  pictures[0]!.onError()
  await vi.waitFor(() => expect(has(from)).toBe(DRAWING))
  expect(drawn).toHaveLength(2)
  expect([...disk]).toStrictEqual([[path, DRAWING]])
})

test('a live character whose page the system ended comes back as it was, and is still after three right after each other', async () => {
  let now = 1000
  vi.spyOn(performance, 'now').mockImplementation(() => now)
  await starting({ agent, live: true, mood: 'idle' })
  const live = (): Page | undefined => [...there].find((page) => page.props.source.html.includes('mountAvatar(document'))
  expect(live()!.props.source.html).toContain("let mood = 'idle'")
  shown = [{ agent, live: true, mood: 'thinking' }]
  look()
  live()!.end()
  expect(live()!.props.source.html).toContain("let mood = 'thinking'")
  live()!.end()
  expect(live()).toBeDefined()
  // One that lasted: the system wanted the memory, however many times.
  for (let i = 0; i < 5; i++) {
    now += 60_000
    live()!.end()
    expect(live()).toBeDefined()
  }
  for (let i = 0; i < 3; i++) live()!.end()
  expect(live()).toBeUndefined()
  await vi.waitFor(() => expect(has(from)).toBe(DRAWING))
})
