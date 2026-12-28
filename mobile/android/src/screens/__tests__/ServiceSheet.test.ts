import { createElement } from 'react'
import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest'
import type { ReactElement } from 'react'
import type { CatalogService, Connection, ConnectOutcome } from '../../core/Connections'
import { ServiceSheet } from '../Connectors'
import { clearScreen, onScreen, type Piece } from './onScreen'

const phone = vi.hoisted(() => ({ store: {} as Record<string, unknown>, opened: [] as string[], opens: true, begun: [] as string[], english: false }))
const named = vi.hoisted(() => (...names: string[]) => Object.fromEntries(names.map((name) => [name, name])))
vi.mock('react', async (original) => ({ ...(await original<object>()), ...(await import('./onScreen')).hooks }))
vi.mock('react-native', () => named('ScrollView', 'Text', 'View'))
vi.mock('../../app/Links', () => ({ Links: { signInBegun: (server: string) => phone.begun.push(server) } }))
vi.mock('../../app/Nav', () => ({}))
vi.mock('../../app/Store', () => ({ useStore: () => phone.store }))
vi.mock('../../ui/Design', () => ({ ...named('Icon', 'Pill'), Icons: {} }))
vi.mock('../../ui/L10n', () => ({ L10n: { get isEnglish() { return phone.english }, locale: 'pt-BR' }, t: (x: string, ...with_: string[]) => with_.reduce((s, w) => s.replace('%@', w), x) }))
vi.mock('../../ui/Scaffolds', () => named('Confirm', 'Screen', 'Sheet', 'WholeTitle'))
vi.mock('../../ui/Theme', () => ({ Theme: { agent: () => '' }, alpha: () => '', body: () => ({}), display: () => ({}), useTheme: () => ({}) }))
vi.mock('../YouForms', () => ({
  ...named('YouAction', 'YouBarMenu', 'YouDivider', 'YouErrorLine', 'YouField', 'YouList', 'YouLoading', 'YouMenuItem', 'YouPicker', 'YouRow', 'YouRows', 'YouSearchField', 'YouSection', 'YouSpinner', 'YouText', 'YouUnavailable'),
  youCopy: () => {},
  youOpenOutside: async (url: string) => { phone.opened.push(url); return phone.opens },
  youWords: String,
}))

type More = Piece['props'] & { secret?: boolean; text?: string; onChange?: (v: string) => void; onSelect?: (v: string) => void; confirm?: string | null; onClosing?: () => void; header?: string; accessibilityLiveRegion?: string }
const PAGE = 'https://linear.app/oauth?state=s1'
const AHEAD = 'Você entra na página do serviço, que abre no navegador. Use uma conta que tenha só o que os agentes precisam.'
const UNSAFE = 'O serviço deu uma página de entrada que não é um endereço https seguro, então o app não abre. Nada foi conectado.'
const UNOPENED = 'Não consegui abrir o navegador do celular. Toque em “Abrir a página de entrada” para tentar de novo.'
const MISSING = 'Preencha o Client ID do aplicativo para continuar.'
const LATE = 'O prazo de 10 minutos para entrar passou.'
let out: ConnectOutcome
let sent: unknown[]
let closed: number

const shown = (): (Piece & { props: More })[] => onScreen(createElement(ServiceSheet, { onDismiss: () => { closed++ } }))
const texts = (): unknown[] => shown().map(({ props }) => props.text ?? props.children)
const fields = (): { secret: boolean | undefined; value: string | undefined; onChange: (v: string) => void }[] =>
  shown().filter((p) => p.type === 'YouField').map(({ props }) => ({ secret: props.secret, value: props.value, onChange: props.onChange! }))
const tap = (title: string): void => shown().find(({ props }) => props.title === title)!.props.onClick!()
const settled = async (): Promise<void> => { for (let i = 0; i < 10; i++) await Promise.resolve() }
const sheet = (): More => shown().find((p) => p.type === 'Sheet')!.props
/** The server's answers wait here to be brought. */
const held = (): { bring: (out: ConnectOutcome | null) => void; fail: (why: string) => void }[] => {
  const answers: { bring: (out: ConnectOutcome | null) => void; fail: (why: string) => void }[] = []
  phone.store.connect = (_: unknown, typed: unknown) => {
    sent.push(typed)
    return new Promise((bring, no) => answers.push({ bring, fail: (why) => no(why) }))
  }
  return answers
}
const signIn: ConnectOutcome = { kind: 'page', page: PAGE, signIn: 'i1' }
/** Asks to connect by the address, with a key typed in. */
const ask = async (): Promise<void> => {
  tap('Conectar pelo endereço')
  shown().find((p) => p.type === 'YouPicker')!.props.onSelect!('token')
  fields()[2]!.onChange('the-key')
  shown().find((p) => p.type === 'Sheet')!.props.onConfirm!()
  await settled()
}

const pick = (auth: string): void => shown().find((p) => p.type === 'YouPicker')!.props.onSelect!(auth)
/** The same by the service's page, from wherever the form is. */
const askAtItsPage = async (): Promise<void> => {
  if (shown().some((p) => p.type === 'YouPicker')) pick('oauth')
  else tap('Conectar pelo endereço')
  phone.store.connect = async (_: unknown, typed: unknown) => { sent.push(typed); return out }
  sheet().onConfirm!()
  await settled()
}

beforeEach(() => {
  vi.useFakeTimers()
  clearScreen()
  out = { kind: 'page', page: PAGE, signIn: 'i1' }
  sent = []
  closed = 0
  phone.opened = []
  phone.opens = true
  phone.begun = []
  phone.english = false
  phone.store = {
    server: { id: 'ana' },
    changingConnection: () => false,
    managesConnections: true,
    connections: { callback: '', signedIn: [], refused: [] },
    refusedSignIn: null,
    launch: (work: () => Promise<unknown>) => void work(),
    connect: async (_: unknown, typed: unknown) => { sent.push(typed); return out },
  }
})
afterEach(() => { vi.useRealTimers() })

describe('connecting a service', () => {
  test('hides the key as it is typed, and nothing else', async () => {
    const answers = held()
    await ask()
    expect(sent).toEqual([{ auth: 'token', token: 'the-key' }])
    // The address, the name and the key.
    expect(fields().map((f) => f.secret)).toEqual([false, false, true])
    answers[0]!.fail('No.')
    await settled()
    out = { kind: 'needsApp' }
    await askAtItsPage()
    // The address, the name, and what the company's own app is known by.
    expect(fields().map((f) => f.secret)).toEqual([false, false, false, true])
  })

  test("the company's own app is asked for only with the service's page, and what was typed comes back with it", async () => {
    out = { kind: 'needsApp' }
    await askAtItsPage()
    fields()[3]!.onChange('its-secret')
    sheet().onConfirm!()
    await settled()
    expect(texts()).toContain(MISSING)
    for (const auth of ['token', 'none']) {
      pick(auth)
      expect(texts()).not.toContain(MISSING)
      expect(shown().some(({ props }) => props.header === 'Um aplicativo da sua empresa')).toBe(false)
      expect(fields()).toHaveLength(auth === 'token' ? 3 : 2)
    }
    pick('oauth')
    expect(shown().some(({ props }) => props.header === 'Um aplicativo da sua empresa')).toBe(true)
    expect(fields().map((f) => f.value)).toEqual(['', '', '', 'its-secret'])
  })

  test('says before the tap that the page is the service\'s, and only where that is how one signs in', () => {
    tap('Conectar pelo endereço')
    expect(sheet().confirm).toBe('Conectar')
    expect(texts()).toContain(AHEAD)
    shown().find((p) => p.type === 'YouPicker')!.props.onSelect!('token')
    expect(texts()).not.toContain(AHEAD)
  })

  test('opens the page as soon as it is known, and keeps the way to open it again', async () => {
    const answers = held()
    await ask()
    expect(phone.opened).toEqual([])
    answers[0]!.bring(signIn)
    await settled()
    expect(phone.opened).toEqual([PAGE])
    expect(texts().join()).toContain('linear.app')
    tap('Abrir a página de entrada')
    expect(phone.opened).toEqual([PAGE, PAGE])
  })

  test('asks once and opens once for two taps before the next drawing', async () => {
    const answers = held()
    tap('Conectar pelo endereço')
    const { onConfirm } = sheet()
    onConfirm!()
    onConfirm!()
    await settled()
    expect(sent).toHaveLength(1)
    answers[0]!.bring(signIn)
    await settled()
    // Nor once the page came, from the drawing before it.
    onConfirm!()
    await settled()
    expect([sent.length, phone.opened]).toEqual([1, [PAGE]])
  })

  test('opens nothing by itself while it waits, back from the browser or not', async () => {
    await ask()
    for (let i = 0; i < 5; i++) {
      vi.advanceTimersByTime(60_000)
      phone.store.connections = { callback: '', signedIn: [], refused: [] }
      shown()
      await settled()
    }
    expect(phone.opened).toEqual([PAGE])
  })

  test.each<[string, () => void]>([
    ['begins to close', () => sheet().onClosing!()],
    ['is closed', () => sheet().onDismiss!()],
    ['goes back to the services', () => sheet().onCancel!()],
    ['leaves the screen', () => { onScreen(null) }],
    ['is of who lost the right', () => { phone.store.managesConnections = false }],
  ])('opens nothing when it %s before the page is known', async (_, leave) => {
    const answers = held()
    await ask()
    leave()
    answers[0]!.bring(signIn)
    await settled()
    expect([phone.opened, phone.begun]).toEqual([[], []])
    expect(texts()).not.toContain('Esperando você entrar…')
  })

  test('says nothing of one left behind in the form of the next', async () => {
    const answers = held()
    await ask()
    sheet().onCancel!()
    tap('Conectar pelo endereço')
    answers[0]!.fail('Not that one.')
    await settled()
    expect(texts()).not.toContain('Not that one.')
  })

  test('says why it opens no address but a safe one', async () => {
    out = { kind: 'page', page: 'http://linear.app/oauth?state=s1', signIn: 'i1' }
    await ask()
    expect(texts()).toContain(UNSAFE)
    expect([phone.opened, phone.begun]).toEqual([[], []])
    expect(shown().some(({ props }) => props.title === 'Abrir a página de entrada')).toBe(false)
  })

  test('says aloud when the phone opens no browser, with the way to try again', async () => {
    phone.opens = false
    await ask()
    const said = shown().find(({ props }) => props.text === UNOPENED)
    expect(said?.within.some(({ props }) => (props as More).accessibilityLiveRegion === 'assertive')).toBe(true)
    phone.opens = true
    tap('Abrir a página de entrada')
    await settled()
    expect(texts()).not.toContain(UNOPENED)
    expect(phone.opened).toEqual([PAGE, PAGE])
  })

  test('says a lost answer as the doubt it is, and may be asked again', async () => {
    const answers = held()
    const DOUBT = 'Não sei se o serviço foi conectado. Confira a lista antes de tentar de novo.'
    await ask()
    answers[0]!.fail(DOUBT)
    await settled()
    expect(texts()).toContain(DOUBT)
    expect(texts()).not.toContain('A entrada foi recusada. Nada foi conectado.')
    expect(phone.opened).toEqual([])
    sheet().onConfirm!()
    await settled()
    answers[1]!.bring(signIn)
    await settled()
    expect(phone.opened).toEqual([PAGE])
  })

  test('says by itself when its 10 minutes passed, and starts again with nothing typed', async () => {
    await ask()
    vi.advanceTimersByTime(9 * 60_000)
    expect(texts()).not.toContain(LATE)
    vi.advanceTimersByTime(65_000)
    expect(texts()).toContain(LATE)
    expect(shown().some(({ props }) => props.title === 'Abrir a página de entrada')).toBe(false)
    tap('Começar de novo')
    expect(texts()).not.toContain(LATE)
    expect(fields().map((f) => f.value)).toEqual(['', ''])
    expect(closed).toBe(0)
  })

  test("says the server's no to it, and not to another", async () => {
    await ask()
    phone.store.refusedSignIn = { state: 's2', why: 'Not that one.' }
    expect(texts()).not.toContain('Not that one.')
    phone.store.refusedSignIn = { state: 's1', why: 'Not today.' }
    expect(texts()).toContain('Not today.')
    expect(closed).toBe(0)
  })

  test('ends as soon as the server says it was refused, and starts again', async () => {
    const REFUSED = 'A entrada foi recusada. Nada foi conectado.'
    await ask()
    phone.store.connections = { callback: '', signedIn: [], refused: ['i2'] }
    expect(texts()).not.toContain(REFUSED)
    phone.store.connections = { callback: '', signedIn: [], refused: ['i1'] }
    expect(texts()).toContain(REFUSED)
    expect(shown().some(({ props }) => props.title === 'Abrir a página de entrada')).toBe(false)
    expect(closed).toBe(0)
    tap('Começar de novo')
    expect(texts()).not.toContain(REFUSED)
    expect(fields().map((f) => f.value)).toEqual(['', ''])
  })

  test('has its way back expected on that server once there is a page to sign in at', async () => {
    out = { kind: 'needsApp' }
    await ask()
    expect(phone.begun).toEqual([])
    out = { kind: 'page', page: PAGE, signIn: 'i1' }
    shown().find((p) => p.type === 'Sheet')!.props.onConfirm!()
    await settled()
    expect(phone.begun).toEqual(['ana'])
  })

  test('closes once the server says that it is connected', async () => {
    await ask()
    shown()
    expect(closed).toBe(0)
    phone.store.connections = { callback: '', signedIn: ['i1'], refused: [] }
    shown()
    expect(closed).toBe(1)
  })
})

describe('what agents can do in a service, before connecting it', () => {
  const TITLE = 'O que os agentes poderão fazer'
  const ASKS = 'Cada mudança espera a aprovação de quem fez o pedido.'
  const WHO = 'Nenhum agente tem acesso até você escolher quais, depois de conectar. A lista exata de ferramentas também aparece ali.'
  type Rows = { items: readonly CatalogService[]; row: (s: CatalogService) => ReactElement<{ onClick: () => void }> }
  /** Taps a service in the list, `changed` or as the catalog has it. */
  const choose = (id: string, changed: Partial<CatalogService> = {}): CatalogService => {
    const rows = shown().filter((p) => p.type === 'YouRows').map(({ props }) => props as unknown as Rows)
    const { items, row } = rows.find((r) => r.items.some((s) => s.id === id))!
    const service = { ...items.find((s) => s.id === id)!, ...changed }
    row(service).props.onClick()
    return service
  }
  const section = () => shown().find(({ props }) => props.header === TITLE)
  /** The words of each part that a screen reader says at once. */
  const said = (): unknown[][] => {
    const pieces = shown()
    const whole = pieces.filter((p) => p.type === 'View' && (p.props as { accessible?: boolean }).accessible === true && p.within.some(({ props }) => (props as More).header === TITLE))
    return whole.map(({ props }) => pieces.filter((p) => p.type === 'Text' && p.within.some((outer) => outer.props === props)).map((p) => p.props.children))
  }

  test.each([['pt', false], ['en', true]] as const)('is a line for reading and one for changes, each read as a whole, in %s', (_, english) => {
    phone.english = english
    const { reads, writes } = choose('linear')
    expect(said()).toEqual([['Leitura', reads], ['Escrita', writes, ASKS]])
    expect(reads).toMatch(english ? /documents and comments/ : /documentos e comentários/)
    expect(section()!.props.footer).toBe(WHO)
  })

  test('says nothing of changes where agents only read', () => {
    const { reads } = choose('context7')
    expect(said()).toEqual([['Leitura', reads]])
    expect(section()!.props.footer).toBe(WHO)
  })

  test('comes before the page of the service is announced, with the way to connect in the bar', () => {
    choose('linear')
    const all = texts()
    expect(all.indexOf('Escrita')).toBeGreaterThan(-1)
    expect(all.indexOf(AHEAD)).toBeGreaterThan(all.indexOf('Escrita'))
    expect(sheet().confirm).toBe('Conectar')
  })

  test('is never cut nor held to a height', () => {
    choose('linear')
    const inside = shown().filter((p) => p.within.some(({ props }) => (props as More).header === TITLE))
    expect(inside.length).toBeGreaterThan(0)
    for (const { props } of inside) {
      expect(props.numberOfLines).toBeUndefined()
      expect(JSON.stringify(props.style ?? null)).not.toMatch(/"(?:height|maxHeight)"/)
    }
  })

  test('leaves no empty section for a service with no list', () => {
    choose('linear', { reads: null, writes: null })
    expect(sheet().title).toBe('Conectar Linear')
    expect(section()).toBeUndefined()
  })

  test('is not there by the address', () => {
    tap('Conectar pelo endereço')
    expect(texts()).toContain(AHEAD)
    expect(section()).toBeUndefined()
  })

  test('is not there connecting again', () => {
    const again: Connection = { id: 'c1', name: 'Linear', origin: 'https://mcp.linear.app', catalog: 'linear', auth: 'oauth', state: 'signin', checkedAt: 5, reads: 3, writes: 2, leftOut: 0, access: {}, blocked: null }
    const pieces = onScreen(createElement(ServiceSheet, { again, onDismiss: () => {} })) as (Piece & { props: More })[]
    expect(pieces.find((p) => p.type === 'Sheet')!.props.title).toBe('Conectar Linear de novo')
    expect(pieces.some(({ props }) => props.text === AHEAD)).toBe(true)
    expect(pieces.some(({ props }) => props.header === TITLE)).toBe(false)
  })
})
