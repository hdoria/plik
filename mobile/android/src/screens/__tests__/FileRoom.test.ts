import { type ReactElement, createElement as h } from 'react'
import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest'
import { LocalTab } from '../../app/Tab'
import { FileRoomBook, type RoomAsked } from '../../core/FileRoom'
import { Inbox, type JSON as Json, type NearRoom } from '../../core/Models'
import { FileRoomCard, MyFileRoomCard, RoomNearCard } from '../FileRoom'
import { clearScreen, onScreen, type Piece, spoken } from './onScreen'

const phone = vi.hoisted(() => ({ store: {} as Record<string, unknown>, opened: [] as unknown[], tabShown: true, Refused: class extends Error {} }))
const named = vi.hoisted(() => (...names: string[]) => Object.fromEntries(names.map((name) => [name, name])))
const fill = vi.hoisted(() => (x: string, ...args: unknown[]) => args.reduce<string>((out, arg) => out.replace(/%@|%lld/, String(arg)), x).replaceAll('%%', '%'))
vi.mock('react', async (original) => ({ ...(await original<object>()), ...(await import('./onScreen')).hooks }))
vi.mock('react-native', () => named('Pressable', 'ScrollView', 'Text', 'View'))
vi.mock('../../app/Nav', () => ({ Route: { Usage: 'usage' }, useNav: () => ({ open: (route: unknown) => void phone.opened.push(route) }), useTabShown: () => phone.tabShown }))
vi.mock('../../app/Store', () => ({ Refusal: phone.Refused, useStore: () => phone.store, useStoreRef: () => phone.store }))
vi.mock('../../ui/Design', () => ({ ...named('Field', 'GroupLabel', 'Icon', 'IconTile', 'PillButton', 'SoftButton'), Icons: {}, card: () => ({}) }))
vi.mock('../../ui/L10n', () => ({ L10n: { locale: 'pt-BR', isEnglish: false }, t: fill, tp: fill }))
vi.mock('../../ui/Scaffolds', () => named('Confirm', 'Sheet'))
vi.mock('../../ui/Theme', () => ({ body: () => ({}), display: () => ({}), useTheme: () => ({ danger: 'red', accent: 'blue' }) }))
vi.mock('../../ui/When', () => ({ When: { moment: (ms: number) => `hora ${ms}` } }))
vi.mock('../Invites', () => named('LoadFailed'))
vi.mock('../YouForms', () => named('YouLoading'))

const MB = 1024 * 1024
const ana = { id: 'ana', name: 'Ana', used: 30 * MB, unseen: 20 * MB, part: { files: 2, bytes: 20 * MB, mark: 'a' } }
/** Who reads this may not free hers: only the owner does. */
const bia = { id: 'bia', name: 'Bia', used: 9 * MB, unseen: 8 * MB, suspended: true }
const leo = { id: 'leo', name: 'Leo', used: MB }
const everybody: Record<string, Json> = { limit: 100 * MB, personLimit: 50 * MB, used: 45 * MB, until: 70, people: [ana, bia, leo], team: { used: 5 * MB, part: { files: 3, bytes: 4 * MB, mark: 't' } } }
const big = { messageId: 'm1', conversationId: 'c1', at: 5, bytes: 20 * MB, names: ['plan.pdf', 'b.png', 'c.png'] }

let answers: Record<string, Json>
let sent: { params: Json; end: (answer?: Json) => void }[]
let asked: string[]
let line: { you: string | null; isAdmin: boolean; methods: string[]; serves: (...need: string[]) => boolean; request: (method: string, params: Json) => Promise<Json> }
let book: FileRoomBook

const settled = (): Promise<void> => new Promise((done) => setTimeout(done))
const shown = async (node: ReactElement): Promise<Piece[]> => {
  onScreen(node)
  await settled()
  return onScreen(node)
}
const words = (all: Piece[]): string[] => all.filter((p) => p.type === 'Text').map((p) => String(p.props.children))
const frees = (all: Piece[]) => all.filter((p) => p.props.title === 'Liberar').map((p) => p.props)
const question = (all: Piece[]) => all.find((p) => p.type === 'Confirm')?.props as { title: string; message: string; action: string; destructive: boolean; onDismiss: () => void; onConfirm: () => void } | undefined
const usage = (): ReactElement => h('View', {}, h(FileRoomCard))
const own = (): ReactElement => h('View', {}, h(LocalTab.Provider, { value: 3 }, h(MyFileRoomCard)))
/** The answer yes of the dialog, which closes itself first. */
const confirm = (): void => {
  const open = question(onScreen(usage()))!
  open.onDismiss()
  open.onConfirm()
}

beforeEach(() => {
  clearScreen()
  phone.opened = []
  phone.tabShown = true
  answers = { attachmentRoom: everybody, myAttachmentRoom: { limit: 50 * MB, used: 25 * MB, largest: [big] } }
  sent = []
  asked = []
  line = {
    you: 'me',
    isAdmin: true,
    methods: ['attachmentRoom', 'releaseAttachmentRoom', 'myAttachmentRoom'],
    serves: (...need) => need.every((name) => line.methods.includes(name)),
    request: async (method, params) => {
      asked.push(method)
      if (method !== 'releaseAttachmentRoom') return answers[method]!
      return new Promise((end) => sent.push({ params, end: (answer = { bytes: 1, files: 1 }) => end(answer) }))
    },
  }
  book = new FileRoomBook(line, () => {})
  phone.store = {
    fileRoom: book,
    revision: 0,
    problem: null,
    launch: (work: () => Promise<unknown>) => void work(),
    freeRoom: async (what: RoomAsked) => void (await book.free(what)),
    conversation: (id: string) => (id === 'c1' ? { id } : null),
    title: () => 'obras',
    agent: (id: string) => (id === 'lia' ? { name: 'Lia' } : null),
    openHit: async (...to: unknown[]) => void phone.opened.push(to),
  }
})
afterEach(() => {
  vi.restoreAllMocks()
  vi.useRealTimers()
})

describe('everybody’s, in Uso', () => {
  test('says how much there is, and of whom, as its page does', async () => {
    expect(onScreen(usage()).some((p) => p.type === 'YouLoading')).toBe(true)
    const all = await shown(usage())
    expect(words(all)).toEqual([
      'Espaço dos arquivos', expect.stringContaining('As cópias guardadas em Documentos não contam.'),
      '45 MB', 'de 100 MB em uso', '45% usado, restam 55 MB.',
      'De quem são os arquivos', expect.stringContaining('Cada pessoa pode ocupar até 50 MB.'),
      'Ana', '30 MB', '20 MB em conversas que você não lê',
      'Bia', '9 MB', 'conta suspensa', '8 MB em conversas que você não lê', 'Só o dono da instalação pode liberar.',
      'Leo', '1 MB',
      'Só da equipe', '5 MB', expect.stringContaining('Nenhuma pessoa consegue apagar sozinha.'),
    ])
  })

  test('a screen reader hears how full it is, and tells one button from another', async () => {
    const all = await shown(usage())
    const bar = all.find((p) => p.props.accessibilityRole === 'progressbar')!.props as { accessibilityLabel: string; accessibilityValue: unknown }
    expect([bar.accessibilityLabel, bar.accessibilityValue]).toEqual(['Espaço dos arquivos', { min: 0, max: 100, now: 45 }])
    expect(frees(all).map((p) => p.label)).toEqual(['Liberar espaço: Ana', 'Liberar espaço: Só da equipe'])
    expect(spoken(all).filter((x) => x === 'Ana')).toHaveLength(1)
  })

  test('full, it says what nobody can do any more', async () => {
    answers.attachmentRoom = { ...everybody, used: 120 * MB }
    expect(words(await shown(usage()))).toContain('Não cabe mais nenhum arquivo: ninguém envia arquivo nas conversas até alguém abrir espaço.')
  })

  test('with no file at all, there is nobody to list', async () => {
    answers.attachmentRoom = { ...everybody, used: 0, people: [], team: { used: 0 } }
    expect(words(await shown(usage()))).not.toContain('De quem são os arquivos')
  })

  test.each([
    ['who is not an administrator', () => { line.isAdmin = false }],
    ['a server that knows none', () => { line.methods = ['myAttachmentRoom'] }],
  ])('isn’t there for %s', async (_, sets) => {
    sets()
    expect([await shown(usage()), asked]).toEqual([[expect.anything()], []])
  })

  test('on a server that frees none, it is only read', async () => {
    line.methods = ['attachmentRoom']
    const all = await shown(usage())
    expect([words(all).includes('Ana'), frees(all)]).toEqual([true, []])
  })

  test('a reading that failed offers another', async () => {
    answers.attachmentRoom = null
    const failed = (await shown(usage())).find((p) => p.type === 'LoadFailed')!
    answers.attachmentRoom = everybody
    ;(failed.props as unknown as { retry: () => void }).retry()
    await settled()
    const all = onScreen(usage())
    expect([all.some((p) => p.type === 'LoadFailed'), words(all).includes('45 MB')]).toEqual([false, true])
  })

  test('is read again each time the screen opens', async () => {
    await shown(usage())
    onScreen(null)
    expect(book.all.view).toBeNull()
    await shown(usage())
    expect(asked).toEqual(['attachmentRoom', 'attachmentRoom'])
  })
})

describe('freeing some', () => {
  beforeEach(() => shown(usage()))

  test('asks first: how many, how much, whose, until when, and that there is no way back', () => {
    frees(onScreen(usage()))[0]!.onClick!()
    const { title, message, action, destructive } = question(onScreen(usage()))!
    expect({ title, action, destructive }).toEqual({ title: 'Liberar 20 MB?', action: 'Apagar arquivos', destructive: true })
    expect(message).toMatch(/^Serão apagados 2 arquivos de Ana, 20 MB no total, em conversas que você não lê\.\n\nIsso não tem volta\. .* depois de hora 70\.$/)
    expect(sent).toEqual([])
  })

  test('the team’s says which those are, and goes with no one’s name', async () => {
    frees(onScreen(usage()))[1]!.onClick!()
    expect(question(onScreen(usage()))!.message).toMatch(/^Serão apagados 3 arquivos, 4 MB no total: os que agentes fizeram em canais/)
    confirm()
    await settled()
    expect(sent.map((s) => s.params)).toEqual([{ until: 70, mark: 't' }])
  })

  test('a no leaves all as it is', () => {
    frees(onScreen(usage()))[0]!.onClick!()
    question(onScreen(usage()))!.onDismiss()
    expect([question(onScreen(usage())), sent]).toEqual([undefined, []])
  })

  test('takes what was confirmed, once, and no other until what is left is here', async () => {
    frees(onScreen(usage()))[0]!.onClick!()
    const { onConfirm } = question(onScreen(usage()))!
    onConfirm()
    onConfirm()
    await settled()
    expect(sent.map((s) => s.params)).toEqual([{ personId: 'ana', until: 70, mark: 'a' }])
    expect(frees(onScreen(usage())).map((p) => p.enabled)).toEqual([false, false])
    answers.attachmentRoom = { ...everybody, used: 25 * MB, until: 90, people: [{ id: 'ana', name: 'Ana', used: 10 * MB }, bia, leo] }
    sent[0]!.end()
    await settled()
    const all = onScreen(usage())
    expect([words(all).includes('25 MB'), frees(all).map((p) => [p.label, p.enabled])]).toEqual([true, [['Liberar espaço: Só da equipe', true]]])
  })

  test('with the role goes the question, which doesn’t come back with it', async () => {
    frees(onScreen(usage()))[0]!.onClick!()
    const { onConfirm } = question(onScreen(usage()))!
    line.isAdmin = false
    book.doubt()
    expect(onScreen(usage())).toHaveLength(1)
    line.isAdmin = true
    book.doubt()
    await settled()
    expect([words(onScreen(usage())).includes('Ana'), question(onScreen(usage()))]).toEqual([true, undefined])
    onConfirm()
    await settled()
    expect(sent).toEqual([])
  })
})

describe('each person’s own', () => {
  test('says how much, and the messages that take the most, each of which opens', async () => {
    answers.myAttachmentRoom = { limit: 50 * MB, used: 25 * MB, largest: [big, { ...big, messageId: 'm2', conversationId: 'gone', names: ['x.png'], bytes: MB, agentId: 'lia' }, { ...big, messageId: 'm3', conversationId: 'gone', names: ['y.png'] }] }
    const all = await shown(own())
    expect(words(all)).toEqual([
      'Os seus arquivos nas conversas', '25 MB', 'de 50 MB em uso', '50% usado, restam 25 MB.',
      'Os que mais ocupam', expect.stringContaining('Abra a mensagem para apagar os que você enviou.'),
      'plan.pdf e mais 2', 'obras · hora 5', '20 MB',
      'x.png', 'feito por Lia · hora 5', '1 MB',
      'y.png', 'hora 5', '20 MB',
    ])
    all.find((p) => p.type === 'Pressable')!.props.onPress!()
    expect(phone.opened).toEqual([['c1', 'm1', 3]])
  })

  test('is anyone’s to read, and not there on a server that knows none', async () => {
    line.isAdmin = false
    expect(words(await shown(own()))).toContain('25 MB')
    clearScreen()
    line.methods = ['attachmentRoom']
    expect(words(await shown(own()))).toEqual([])
  })

  test('full, it says what they can’t do any more, and with none there is no list', async () => {
    answers.myAttachmentRoom = { limit: 5, used: 5, largest: [] }
    const said = words(await shown(own()))
    expect([said.includes('Não cabe mais nenhum arquivo: você não envia arquivos nas conversas até apagar algum.'), said.includes('Os que mais ocupam')]).toEqual([true, false])
  })

  test('is asked once more after many messages change together, and not as it opens', async () => {
    vi.useFakeTimers()
    onScreen(own())
    await vi.advanceTimersByTimeAsync(2000)
    expect(asked).toEqual(['myAttachmentRoom'])
    for (let revision = 1; revision < 6; revision += 1) {
      phone.store.revision = revision
      onScreen(own())
      await vi.advanceTimersByTimeAsync(400)
    }
    expect(asked).toHaveLength(1)
    await vi.advanceTimersByTimeAsync(600)
    expect(asked).toHaveLength(2)
    // Gone from the screen, what was waiting asks for nothing.
    phone.store.revision = 9
    onScreen(own())
    onScreen(null)
    await vi.advanceTimersByTimeAsync(2000)
    expect(asked).toHaveLength(2)
  })

  test('behind another tab it asks for nothing, and once when the person is back, if anything changed', async () => {
    vi.useFakeTimers()
    const draw = async (tabShown: boolean, revision: number): Promise<number> => {
      Object.assign(phone, { tabShown })
      phone.store.revision = revision
      onScreen(own())
      await vi.advanceTimersByTimeAsync(2000)
      return asked.length
    }
    expect([await draw(true, 0), await draw(false, 0), await draw(true, 0)]).toEqual([1, 1, 1])
    expect([await draw(false, 1), await draw(false, 2), await draw(true, 2), await draw(false, 2), await draw(true, 2)]).toEqual([1, 1, 2, 2, 2])
  })
})

describe('nearly full, in Pra você', () => {
  const near = (since: number): NearRoom => Inbox.decode({ fileRoom: { limit: 1000 * MB, used: 999.9 * MB, since } }).fileRoom!
  let now: number
  let among: string
  let gone: { since: number; end: (error?: Error) => void }[]
  let told: unknown[]
  const card = (since = 5): Piece[] => onScreen(h('View', {}, h(RoomNearCard, { near: near(since), among })))
  const dismiss = (all: Piece[]) => all.find((p) => p.props.title === 'Dispensar')!.props
  beforeEach(() => {
    now = 0
    among = ''
    vi.spyOn(performance, 'now').mockImplementation(() => now)
    gone = []
    told = []
    phone.store.tell = (...said: unknown[]) => void told.push(said)
    phone.store.dismissRoom = ({ since }: NearRoom) => new Promise((done, fail) => gone.push({ since, end: (error) => (error === undefined ? done(true) : fail(error)) }))
    card()
    now += 700
  })

  test('says how much is gone, never all while some is left, and opens where some is freed', () => {
    const all = card()
    expect(words(all)).toEqual(['Espaço dos arquivos', '99% do espaço dos arquivos das conversas já foi usado.', '999,9 MB de 1.000 MB. Sem espaço, ninguém envia arquivo nas conversas até alguém liberar.'])
    all.find((p) => p.type === 'Pressable')!.props.onPress!()
    expect(phone.opened).toEqual(['usage'])
  })

  test('is dismissed once, which a screen reader tells from the limits’', async () => {
    const { onClick, label } = dismiss(card())
    expect(label).toBe('Dispensar: 99% do espaço dos arquivos das conversas já foi usado.')
    onClick!()
    onClick!()
    expect([dismiss(card()).enabled, gone.map((g) => g.since)]).toEqual([false, [5]])
    gone[0]!.end()
    await settled()
    expect(dismiss(card()).enabled).toBe(true)
  })

  test('refused, it says so and stays', async () => {
    dismiss(card()).onClick!()
    gone[0]!.end(new phone.Refused('No.'))
    await settled()
    expect([phone.store.problem, dismiss(card()).enabled]).toEqual(['Não consegui dispensar. Tente de novo.', true])
  })

  test.each([['what is over it moves', () => { among = 'another' }, 5], ['it is another one', () => {}, 6]])('a tap as %s dismisses nothing', (_, moves, since) => {
    moves()
    dismiss(card(since)).onClick!()
    expect([gone.length, told.length]).toEqual([0, 1])
  })
})
