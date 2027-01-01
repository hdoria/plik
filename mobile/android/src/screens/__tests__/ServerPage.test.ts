import { createElement } from 'react'
import { beforeEach, describe, expect, test, vi } from 'vitest'
import { NotSaved, type OpenFile } from '../../core/OpenFile'
import { disk } from '../../app/__tests__/phone'
import { ServerPage } from '../Artifacts'
import { clearScreen, onScreen, type Piece } from './onScreen'

const phone = vi.hoisted(() => ({ store: {} as Record<string, unknown>, shared: [] as { path: string }[], chooser: Promise.resolve() }))
const named = vi.hoisted(() => (...names: string[]) => Object.fromEntries(names.map((name) => [name, name])))
vi.mock('react', async (original) => ({ ...(await original<object>()), ...(await import('./onScreen')).hooks }))
vi.mock('react-native', () => ({ ...named('ActivityIndicator', 'Modal', 'Pressable', 'Text', 'View'), Animated: {}, PanResponder: {}, PixelRatio: {} }))
vi.mock('react-native-safe-area-context', () => ({}))
vi.mock('expo-image', () => named('Image'))
vi.mock('expo-crypto', () => import('../../app/__tests__/phone'))
vi.mock('expo-file-system', () => import('../../app/__tests__/phone'))
vi.mock('../../app/Secrets', () => ({ Secrets: { get: () => 'secret-token' } }))
vi.mock('../../app/Store', () => ({ useStoreRef: () => phone.store }))
vi.mock('../../ui/Design', () => ({ ...named('Icon', 'IconTile'), Icons: { AutoMirrored: { Rounded: {} } } }))
vi.mock('../../ui/L10n', () => ({ L10n: {}, t: (x: string) => x }))
vi.mock('../../ui/Scaffolds', () => named('Sheet'))
vi.mock('../../ui/Theme', () => ({ ...named('ThemeProvider'), alpha: () => '', body: () => ({}), useTheme: () => ({}) }))
vi.mock('../WebView', () => ({
  ...named('ServerWebView'),
  shareDownload: (came: Came, here: () => boolean) => { if (here()) phone.shared.push(came.file); else came.erase(); return phone.chooser },
}))

type Came = { file: { path: string }; erase: () => void }
const SERVER = 'https://ana.example.com'
const CSV = `${SERVER}/artifact/a1/plan.csv`
type Sheet = Piece['props'] & { working?: string | null; onClosing?: () => void }
type Web = { onShown: (url: string | null) => void; onOpenWindow: (url: string) => void; onDownloaded: (came: Came) => void }

/** What the page asked for, to be brought or refused when the test says. */
let asked: { file: OpenFile; signal: AbortSignal; brings: (bytes: Uint8Array) => void; fails: (e: unknown) => void }[]
let url: string

const all = (): Piece[] => onScreen(createElement(ServerPage, { url, onDismiss: () => {} }))
const sheet = (): Sheet => all().find((p) => p.type === 'Sheet')!.props
const web = (): Web => all().find((p) => p.type === 'ServerWebView')!.props as unknown as Web
const settled = (): Promise<void> => new Promise((done) => setTimeout(done))
const names = (): string[] => phone.shared.map(({ path }) => path.split('/').at(-1)!)

beforeEach(() => {
  clearScreen()
  disk.clear()
  asked = []
  url = CSV
  phone.shared = []
  phone.chooser = Promise.resolve()
  phone.store = {
    server: { id: 's', origin: SERVER },
    problem: null,
    launch: (block: () => Promise<unknown>) => void block(),
    bring: (file: OpenFile, signal: AbortSignal) => new Promise((brings, fails) => asked.push({ file, signal, brings, fails })),
  }
})

describe('the button of an open file', () => {
  test('is there once the file is on the page, and shares what was sent', async () => {
    expect(sheet().confirm).toBeNull()
    web().onShown(CSV)
    expect(sheet()).toMatchObject({ confirm: 'Compartilhar', working: null })
    sheet().onConfirm!()
    expect(sheet()).toMatchObject({ confirm: 'Compartilhar', working: 'Baixando o arquivo…' })
    expect(asked[0]!.file).toStrictEqual({ name: 'plan.csv', path: 'artifact/a1/plan.csv?download=1' })
    const sent = Uint8Array.of(0xe7, 0, 0xff)
    asked[0]!.brings(sent)
    await settled()
    expect(names()).toStrictEqual(['plan.csv'])
    expect(disk.get(phone.shared[0]!.path)).toBe(sent)
    expect(sheet().working).toBeNull()
    expect(phone.store.problem).toBeNull()
  })

  test('asks the server again each time, for a file of its own', async () => {
    web().onShown(CSV)
    for (const n of [0, 1]) {
      sheet().onConfirm!()
      asked[n]!.brings(Uint8Array.of(n))
      await settled()
    }
    expect(asked).toHaveLength(2)
    expect(names()).toStrictEqual(['plan.csv', 'plan.csv'])
    expect(phone.shared.map(({ path }) => disk.get(path))).toStrictEqual([Uint8Array.of(0), Uint8Array.of(1)])
  })

  test('tapped twice, opens one sheet, also while that one is up', async () => {
    let done = (): void => {}
    phone.chooser = new Promise((end) => { done = end })
    web().onShown(CSV)
    sheet().onConfirm!()
    sheet().onConfirm!()
    asked[0]!.brings(new Uint8Array())
    await settled()
    sheet().onConfirm!()
    expect([asked.length, phone.shared.length]).toStrictEqual([1, 1])
    done()
    await settled()
    expect(sheet().working).toBeNull()
  })

  test.each<[string, () => void]>([
    ['pulled down', () => sheet().onClosing!()],
    ['gone', () => void onScreen(null)],
  ])('once the page is %s, nothing opens and nothing is said', async (_, close) => {
    for (const end of ['brings', 'fails'] as const) {
      web().onShown(CSV)
      sheet().onConfirm!()
      const { onDownloaded } = web()
      close()
      onDownloaded({ file: { path: 'cache/shared/1/plan.pdf' }, erase: () => {} })
      const last = asked.at(-1)!
      expect(last.signal.aborted).toBe(true)
      if (end === 'brings') last.brings(new Uint8Array())
      else last.fails(new NotSaved('offline'))
      await settled()
    }
    expect([phone.shared, [...disk], phone.store.problem]).toStrictEqual([[], [], null])
  })

  test.each([
    [new NotSaved('unavailable'), 'Este arquivo não está mais disponível para você.'],
    [new NotSaved('signedOut'), 'Entre de novo para baixar este arquivo.'],
    [new NotSaved('offline'), 'Sem conexão com o seu servidor.'],
    [new Error('no room'), 'Não consegui baixar o arquivo. Tente de novo.'],
  ])('says why it did not come, and shares nothing: %s', async (no, said) => {
    web().onShown(CSV)
    sheet().onConfirm!()
    asked[0]!.fails(no)
    await settled()
    expect([phone.store.problem, phone.shared, [...disk], sheet().working]).toStrictEqual([said, [], [], null])
  })

  test('is of what the page shows: another file, or none', () => {
    web().onShown(CSV)
    web().onShown(`${SERVER}/artifact/b2/notes.txt`)
    sheet().onConfirm!()
    expect(asked[0]!.file.name).toBe('notes.txt')
    for (const other of [`${SERVER}/doc/d1`, 'https://5173-ana.example.com/artifact/a1/plan.csv']) {
      web().onShown(other)
      expect(sheet().confirm).toBeNull()
    }
  })

  test('goes with a page the system ended, and is back with the one that takes its place', async () => {
    web().onShown(CSV)
    web().onShown(null)
    expect(sheet().confirm).toBeNull()
    web().onShown(CSV)
    expect(sheet().confirm).toBe('Compartilhar')
    // What the person had already asked for still comes.
    sheet().onConfirm!()
    web().onShown(null)
    asked[0]!.brings(new Uint8Array())
    await settled()
    expect(names()).toStrictEqual(['plan.csv'])
  })

  test('waits for the page opened in place of the first', () => {
    web().onShown(CSV)
    web().onOpenWindow(`${SERVER}/artifact/b2/notes.txt`)
    expect(sheet().confirm).toBeNull()
    web().onShown(`${SERVER}/artifact/b2/notes.txt`)
    expect(sheet().confirm).toBe('Compartilhar')
  })
})

test('what the page downloads by itself goes to the share sheet as before, once, as it came', async () => {
  url = `${SERVER}/artifact/a1/plan.xlsx`
  const file = { path: 'cache/shared/1/plan.xlsx' }
  web().onDownloaded({ file, erase: () => {} })
  await settled()
  expect(phone.shared).toStrictEqual([file])
  expect(asked).toStrictEqual([])
})
