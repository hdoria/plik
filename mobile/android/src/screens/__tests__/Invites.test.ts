import { createElement as h } from 'react'
import { beforeEach, describe, expect, test, vi } from 'vitest'
import { InviteRights } from '../../core/Invites'
import type { JSON as Json } from '../../core/Models'
import { InviteMaker, InvitesCard, SharedInviteCard } from '../Invites'
import { clearScreen, onScreen, type Piece } from './onScreen'

const phone = vi.hoisted(() => ({ store: {} as Record<string, unknown>, copied: [] as string[], shared: [] as string[], takesBack: true }))
const named = vi.hoisted(() => (...names: string[]) => Object.fromEntries(names.map((name) => [name, name])))
const Refusal = vi.hoisted(
  () =>
    class extends Error {
      constructor(readonly why: string, readonly offline = false, readonly code: string | null = null) {
        super(why)
      }
    },
)
vi.mock('react', async (original) => ({ ...(await original<object>()), ...(await import('./onScreen')).hooks }))
vi.mock('react-native', () => ({
  ...named('Pressable', 'ScrollView', 'Text', 'View'),
  Share: { share: async ({ message }: { message: string }) => void phone.shared.push(message) },
}))
vi.mock('react-native-qrcode-svg', () => ({ default: 'QRCode' }))
vi.mock('react-native-safe-area-context', () => ({ useSafeAreaInsets: () => ({ bottom: 0 }) }))
vi.mock('../../app/Brand', () => ({ brand: { name: 'Acme Works' } }))
vi.mock('../../app/Store', () => ({ Refusal, useStore: () => phone.store }))
vi.mock('../../ui/Design', () => ({ ...named('BigButton', 'Flow', 'GroupLabel', 'Icon', 'Pill', 'QuietButton', 'SoftButton'), card: () => ({}), Icons: {} }))
vi.mock('../../ui/L10n', () => ({
  L10n: { locale: 'pt-BR' },
  t: (x: string, ...args: unknown[]) => args.reduce<string>((text, a) => text.replace('%@', String(a)), x),
}))
vi.mock('../../ui/Scaffolds', () => named('Confirm', 'Sheet'))
vi.mock('../../ui/Theme', () => ({ alpha: () => '', body: () => ({}), display: () => ({}), useTheme: () => ({}) }))
vi.mock('../TeamKit', () => ({
  ...named('FormColumn', 'FormError', 'FormField', 'FormSection', 'FormSheet', 'FormToggle'),
  rememberHaptics: () => ({ success: () => {}, selection: () => {} }),
}))
vi.mock('../../app/CopiedLinks', () => ({
  copyInviteLink: (text: string) => {
    phone.copied.push(text)
    return phone.takesBack
  },
}))

const CODE = 'AbCdEfGhIjKlMnOpQrStUv'
const LINK = `https://ana.example.com/?invite=${CODE}`
const owner = { role: 'owner', permissions: ['invite_members'] }
const inviter = { role: 'member', permissions: ['invite_members'] }
const row = (id: string, more: Record<string, Json> = {}): Json => ({ id, role: 'member', name: 'Júlia', about: '', createdBy: 'p1', createdAt: 1, expiresAt: 2, expired: false, ...more })
const team = (...names: string[]): Json => ({ people: names.map((name) => ({ id: `p-${name}`, name })) })
const made = (id: string, code = CODE): Json => ({ id, code, expiresAt: 9 })
const no = (offline: boolean, code: string | null = null) => new Refusal(offline ? 'Sem conexão' : 'Não pode', offline, code)

type Answer = Json | Error
let asked: { method: string; params: Record<string, Json> }[]
/** What the server says to each method: the same always, or by the order they are asked. */
let answers: Record<string, Answer | Answer[]>
let screen: ReturnType<typeof h>
let closed: number

const said = (method: string): Answer => {
  const all = answers[method] ?? null
  if (!Array.isArray(all) || method === 'openInvites' && !Array.isArray(all[0])) return all as Answer
  return (all.length > 1 ? all.shift() : all[0]) as Answer
}
const settled = () => new Promise<void>((done) => setTimeout(done))
const shown = async (): Promise<Piece[]> => {
  onScreen(screen)
  await settled()
  onScreen(screen)
  await settled()
  return onScreen(screen)
}
const methods = () => asked.map((a) => a.method)
const texts = (all: Piece[]) => all.filter((p) => p.type === 'Text').map((p) => p.props.children)
const of = (all: Piece[], type: string, title?: string): Piece[] => all.filter((p) => p.type === type && (title === undefined || p.props.title === title))
const only = (all: Piece[], type: string, title?: string): Piece => {
  const found = of(all, type, title)
  expect(found, `${type} ${title ?? ''}`).toHaveLength(1)
  return found[0]!
}
/** The link is there to be read by a camera, sent or copied. */
const links = (all: Piece[]) => [...of(all, 'QRCode'), ...of(all, 'BigButton', 'Mandar o convite'), ...of(all, 'QuietButton', 'Copiar o link')].length
const change = (now: object): void => {
  phone.store = Object.assign(Object.create(Object.getPrototypeOf(phone.store)), phone.store, now)
}

beforeEach(() => {
  clearScreen()
  asked = []
  closed = 0
  phone.copied = []
  phone.takesBack = true
  phone.shared = []
  answers = { myAccess: owner, openInvites: [], teams: [], invitePerson: made('h9') }
  phone.store = {
    me: { role: 'owner', limited: false }, people: [], agents: [], conversations: [], invitesRevision: 0, loaded: true, phase: 'live', problem: null,
    server: { origin: 'https://ana.example.com' },
    serves: () => true,
    request: async (method: string, params: Record<string, Json> = {}, decode: (v: Json) => unknown = (v) => v) => {
      asked.push({ method, params })
      const answer = said(method)
      if (answer instanceof Error) throw answer
      return decode(answer)
    },
  }
})

describe('inviting someone', () => {
  const role = (r: string) => ({ role: r, limited: false })
  beforeEach(() => {
    screen = h(InviteMaker, { onDismiss: () => (closed += 1) })
  })
  const email = (all: Piece[]): Piece | undefined => of(all, 'FormField').find((p) => p.props.placeholder === 'E-mail')
  const filled = async (): Promise<Piece[]> => {
    email(await shown())!.props.onValueChange!('lia@example.com')
    return shown()
  }
  const create = async () => {
    only(await filled(), 'FormSheet').props.onConfirm!()
    return shown()
  }

  test('the address comes first and is required, and the server\'s no about it is said there', async () => {
    let all = await shown()
    expect(of(all, 'FormField')[0]).toBe(email(all))
    expect(only(all, 'FormSheet').props.confirmEnabled).toBe(false)
    answers.invitePerson = [no(false, 'email-taken'), no(false, 'limit')]
    all = await create()
    expect(only(all, 'FormError').props.text).toBe('Não pode')
    expect((phone.store as { problem: unknown }).problem).toBeNull()
    all = await filled()
    expect(of(all, 'FormError')).toEqual([])
    only(all, 'FormSheet').props.onConfirm!()
    expect(of(await shown(), 'FormError')).toEqual([])
    expect((phone.store as { problem: unknown }).problem).toBe('Não pode')
  })

  test('a server that sends no email asks for none', async () => {
    change({ serves: (m: string) => m !== 'myEmail' })
    const all = await shown()
    expect(email(all)).toBeUndefined()
    expect(only(all, 'FormSheet').props.confirmEnabled).toBe(true)
  })

  test('the form waits for the live snapshot and for the rights the server says', async () => {
    change({ loaded: false })
    expect(of(await shown(), 'FormSheet')).toEqual([])
    change({ loaded: true })
    expect(of(await shown(), 'FormSheet')).toHaveLength(1)

    clearScreen()
    answers.myAccess = no(true)
    expect(of(await shown(), 'FormSheet')).toEqual([])
    answers.myAccess = { role: 'owner', permissions: [] }
    change({ people: [] })
    const all = await shown()
    expect(of(all, 'FormSheet')).toEqual([])
    expect(texts(all)).toContain('Você não pode convidar pessoas agora.')
  })

  test('what the person sees is asked of whoever may say it, and only of them', async () => {
    expect(of(await shown(), 'FormToggle', 'Todos os agentes e canais abertos')).toHaveLength(1)
    clearScreen()
    answers.myAccess = inviter
    change({ me: role('member') })
    const all = await shown()
    expect(of(all, 'FormToggle')).toEqual([])
    expect(texts(all)).toContain('A pessoa vai ver todos os agentes e canais abertos.')
  })

  test('two taps make one, whose link says what it gives and goes only where the person sends it', async () => {
    answers.openInvites = [row('h9', { name: 'Ana Prado', about: 'financeiro', teams: ['Comercial'] })]
    const form = only(await filled(), 'FormSheet')
    form.props.onConfirm!()
    form.props.onConfirm!() // before the next drawing
    const all = await shown()
    expect(methods().filter((m) => m === 'invitePerson')).toHaveLength(1)
    expect(texts(all)).toEqual(expect.arrayContaining(['Convite pra Ana Prado pronto', 'Membro · financeiro · vê só o que você escolheu · Equipes: Comercial']))
    expect(only(all, 'QRCode').props.value).toBe(LINK)
    expect([phone.copied, phone.shared]).toEqual([[], []])
    only(all, 'QuietButton', 'Copiar o link').props.onClick!()
    only(all, 'BigButton').props.onClick!()
    expect([phone.copied, phone.shared.map((m) => m.endsWith(LINK))]).toEqual([[LINK], [true]])
  })

  const LEAVES = /^Depois de 10 minutos, o app tira o link copiado da área de transferência/
  const leaves = (all: Piece[]) => texts(all).filter((x) => typeof x === 'string' && LEAVES.test(x)).length

  test('once copied, the link says when it leaves the clipboard, until the sheet closes', async () => {
    expect(leaves(await create())).toBe(0)
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })
    try {
      only(onScreen(screen), 'QuietButton', 'Copiar o link').props.onClick!()
      expect(of(onScreen(screen), 'QuietButton', 'Link copiado')).toHaveLength(1)
      vi.advanceTimersByTime(5000) // the button is back to its words
      const all = onScreen(screen)
      expect([of(all, 'QuietButton', 'Copiar o link').length, leaves(all)]).toEqual([1, 1])
    } finally {
      vi.useRealTimers()
    }
  })

  test('where the app cannot take it back, nothing is promised', async () => {
    phone.takesBack = false
    only(await create(), 'QuietButton', 'Copiar o link').props.onClick!()
    const all = await shown()
    expect([phone.copied, of(all, 'QuietButton', 'Link copiado').length, leaves(all)]).toEqual([[LINK], 1, 0])
  })

  test.each([
    ['the permission goes', { role: 'owner', permissions: [] }, {}],
    ['what they see is cut down', inviter, { me: { role: 'member', limited: true } }],
  ])('the link goes from the screen when %s, and the sheet can be closed', async (_, access, now) => {
    if ('me' in now) {
      answers.myAccess = inviter
      change({ me: role('member') })
    }
    expect(links(await create())).toBe(3)
    answers.myAccess = access
    change({ ...now, people: [] })
    const all = await shown()
    expect(links(all)).toBe(0)
    expect(texts(all)).toEqual(['O que você pode fazer aqui mudou. Feche e abra o formulário de novo.'])
    only(all, 'Sheet').props.onDismiss!()
    expect(closed).toBe(1)
    // The right back does not bring a link the server already took back.
    answers.myAccess = 'me' in now ? inviter : owner
    change({ me: role('me' in now ? 'member' : 'owner'), invitesRevision: 9 })
    expect(links(await shown())).toBe(0)
  })

  test('with another role the link waits for the server to say what they may do', async () => {
    await create()
    let say!: (v: Json) => void
    const { request } = phone.store as { request: (m: string, p?: Record<string, Json>, d?: (v: Json) => unknown) => Promise<unknown> }
    change({ me: role('admin'), people: [], request: (m: string, ...rest: []) => (m === 'myAccess' ? new Promise((ok) => { say = ok as typeof say }) : request(m, ...rest)) })
    const all = await shown()
    expect([links(all), texts(all)]).toEqual([0, ['Carregando…']])
    say({ ...owner, role: 'admin' })
    expect(links(await shown())).toBe(3)
  })

  test('signed out, the sheet goes and its link with it', async () => {
    expect(links(await create())).toBe(3)
    change({ phase: 'signedOut' })
    expect(links(await shown())).toBe(0)
    expect(closed).toBe(1)
  })

  test("signed out, what the last person could do doesn't open a form", async () => {
    change({ loaded: false })
    await shown()
    answers.myAccess = no(true)
    change({ phase: 'signedOut', people: [] })
    await shown()
    change({ phase: 'live', loaded: true })
    expect(of(await shown(), 'FormSheet')).toEqual([])
  })
})

const shared = (id: string, more: Record<string, Json> = {}): Json => ({ id, createdBy: 'p1', createdAt: 1, expiresAt: 2, joined: 3, picked: true, status: 'open', teams: ['Vendas'], ...more })
const has = (id: string, more: Record<string, Json> = {}): Json => ({ available: true, link: shared(id, more) })
const asks = (method: string) => asked.filter((a) => a.method === method).map((a) => a.params)
const kind = (all: Piece[], label: string): Piece | undefined =>
  all.find((p) => (p.props as { accessibilityRole?: string }).accessibilityRole === 'radio' && all.some((x) => x.within.includes(p) && x.props.children === label))
const MANY = 'Link para várias pessoas'
const WARNING = 'Quem tiver este link entra no servidor. Mande só para quem deve estar aqui.'

describe('a link for several people', () => {
  beforeEach(() => {
    screen = h(InviteMaker, { onDismiss: () => (closed += 1) })
    answers.sharedInvite = { available: true }
    answers.createSharedInvite = made('l2')
    answers.teams = [[{ id: 't1', name: 'Vendas', right: 'edit' }]] as unknown as Answer[]
    change({ people: [{ id: 'p1', name: 'Ana Prado' }] })
  })
  const many = async (): Promise<Piece[]> => {
    kind(await shown(), MANY)!.props.onPress!()
    return shown()
  }

  test('one asks whom to invite, says what the link does, and sends the same choices once', async () => {
    let all = await many()
    expect(texts(all)).toContain(WARNING)
    // Each one says their own address and name.
    expect(of(all, 'FormField')).toEqual([])
    expect(kind(all, 'Admin')).toBeUndefined()
    ;(only(all, 'FormToggle', 'Vendas').props as { onChange: () => void }).onChange()
    all = await shown()
    const form = only(all, 'FormSheet').props as { confirm: string; onConfirm: () => void }
    expect(form.confirm).toBe('Criar link')
    form.onConfirm()
    form.onConfirm() // two taps
    all = await shown()
    expect(asks('createSharedInvite')).toEqual([{ access: { mode: 'picked', sectors: [], agents: [], channels: [] }, teams: ['t1'] }])
    expect(asks('invitePerson')).toEqual([])
    expect(texts(all)).toEqual(expect.arrayContaining(['Link pronto', WARNING, 'Vale 7 dias, para até 100 pessoas. Copie agora: ele não aparece de novo.', 'Membro · vê só o que você escolheu · Equipes: Vendas']))
    expect([links(all), only(all, 'QRCode').props.value]).toEqual([3, LINK])
    only(all, 'BigButton').props.onClick!()
    expect(phone.shared).toEqual([`Entre no nosso time em Acme Works por este link (vale por 7 dias)\n${LINK}`])
  })

  test('the one there is shows before, and only it is replaced', async () => {
    answers.sharedInvite = has('l1')
    const all = await many()
    expect(texts(all)).toEqual(expect.arrayContaining([
      'O link que está valendo para de funcionar assim que você criar este. Quem já entrou continua.',
      expect.stringMatching(/^por Ana Prado · vale até .* · 3 de 100 entraram · vê só o que você escolheu · Equipes: Vendas$/),
    ]))
    answers.createSharedInvite = [no(false, 'changed'), made('l3')]
    answers.sharedInvite = has('l2', { createdBy: 'p2', joined: 7 })
    only(all, 'FormSheet').props.onConfirm!()
    const now = await shown()
    expect(phone.store.problem).toBe('Não pode')
    expect(texts(now)).toContainEqual(expect.stringMatching(/^vale até .* · 7 de 100 entraram/))
    only(now, 'FormSheet').props.onConfirm!()
    expect(links(await shown())).toBe(3)
    expect(asks('createSharedInvite')).toMatchObject([{ replaces: 'l1' }, { replaces: 'l2' }])
  })

  test('a lost answer is not told as a no, and another can be made', async () => {
    answers.createSharedInvite = [no(true), made('l3')]
    const all = await many()
    answers.sharedInvite = has('l2')
    only(all, 'FormSheet').props.onConfirm!()
    const now = await shown()
    expect(phone.store.problem).toBeNull()
    const doubt = now.find((p) => String(p.props.children).startsWith('A resposta não chegou, e o link pode ter sido criado.'))
    expect(doubt?.props.accessibilityLiveRegion).toBe('assertive')
    expect(only(now, 'FormSheet').props.confirmEnabled).toBe(true)
  })

  test.each([
    ['without email', () => { answers.sharedInvite = { available: false } }],
    ['an older one', () => { change({ serves: (...m: string[]) => !m.some((x) => x.includes('haredInvite')) }) }],
    ['one that gives no answer', () => { answers.sharedInvite = no(true) }],
    ['to who is no administrator', () => { answers.myAccess = inviter; change({ me: { role: 'member', limited: false } }) }],
  ])('a server %s offers no such link, and inviting one person goes on', async (name, now) => {
    now()
    const all = await shown()
    expect(kind(all, MANY)).toBeUndefined()
    expect(of(all, 'FormSheet')).toHaveLength(1)
    if (name === 'an older one' || name === 'to who is no administrator') expect(methods()).not.toContain('sharedInvite')
  })

  test('signed out, the link goes from the screen', async () => {
    only(await many(), 'FormSheet').props.onConfirm!()
    expect(links(await shown())).toBe(3)
    change({ phase: 'signedOut' })
    expect(links(await shown())).toBe(0)
  })
})

describe('the link for several people, in Pessoas', () => {
  const card = (r = new InviteRights(owner)) => {
    screen = h(SharedInviteCard, { rights: r })
  }
  const off = async () => {
    only(await shown(), 'SoftButton', 'Desligar link').props.onClick!()
    return only(await shown(), 'Confirm').props as { onConfirm: () => void; onDismiss: () => void }
  }
  beforeEach(() => {
    card()
    answers.sharedInvite = has('l1')
    change({ people: [{ id: 'p1', name: 'Ana Prado' }] })
  })

  test('says who made it, until when and how many came in, and is read again at the news', async () => {
    let all = await shown()
    expect(texts(all)).toContainEqual(expect.stringMatching(/^por Ana Prado · vale até .* · 3 de 100 entraram/))
    expect(only(all, 'Pill').props.text).toBe('Valendo')
    for (const [status, says] of [['full', 'Completo'], ['expired', 'Vencido'], ['stale', 'Parado']]) {
      answers.sharedInvite = has('l1', { status: status!, joined: 4 })
      change({ invitesRevision: Math.random() })
      all = await shown()
      expect(only(all, 'Pill').props.text).toBe(says)
    }
    expect(texts(all)).toContain('Algo que este link liberava não existe mais, então ninguém entra por ele. Gere outro.')
    answers.sharedInvite = has('l1', { status: 'expired' })
    change({ people: [] })
    expect(texts(await shown())).toContainEqual(expect.stringMatching(/^venceu em /))
  })

  test('turning it off asks first, and goes once', async () => {
    const ask = await off()
    expect(asks('closeSharedInvite')).toEqual([])
    answers.sharedInvite = { available: true }
    ask.onDismiss()
    ask.onConfirm()
    ask.onConfirm() // two taps
    const all = await shown()
    expect(asks('closeSharedInvite')).toEqual([{ id: 'l1' }])
    expect([of(all, 'Confirm').length, of(all, 'SoftButton').length, phone.store.problem]).toEqual([0, 0, null])
  })

  test('another in its place takes the question away, and what the server says is said', async () => {
    const ask = await off()
    answers.sharedInvite = has('l2')
    Object.assign(phone.store, { invitesRevision: 1 })
    expect(of(await shown(), 'Confirm')).toEqual([])
    answers.closeSharedInvite = no(false, 'not-found')
    ask.onConfirm()
    await shown()
    expect(phone.store.problem).toBe('Não pode')
  })

  test('turned off with its answer lost: with the link still there it is a doubt, and no refusal', async () => {
    const ask = await off()
    answers.closeSharedInvite = no(true)
    ask.onConfirm()
    await shown()
    expect(phone.store.problem).toBe('Não deu para saber se deu certo. Confira a lista antes de tentar de novo.')
  })

  test.each([
    ['maker', /quem o criou não pode mais convidar/],
    ['person-gone', /alguém saiu, foi suspenso ou foi removido/],
    ['restored', /o servidor voltou de uma cópia/],
  ])('one that stopped by itself says why: %s', async (why, says) => {
    answers.sharedInvite = { available: true, ended: { at: 1, why } }
    const all = await shown()
    expect(texts(all)).toContainEqual(expect.stringMatching(says))
    expect(of(all, 'SoftButton')).toEqual([])
  })

  test('a server that sends no email says so, and offers none', async () => {
    answers.sharedInvite = { available: false }
    const all = await shown()
    expect(texts(all)).toContainEqual(expect.stringMatching(/^Para criar um link para várias pessoas, este servidor precisa enviar e-mail/))
    expect(of(all, 'SoftButton')).toEqual([])
  })

  test('another link opens the form on it', async () => {
    only(await shown(), 'SoftButton', 'Gerar outro link').props.onClick!()
    const form = only(await shown(), 'FormSheet').props as { confirm: string; confirmEnabled: boolean }
    expect([form.confirm, form.confirmEnabled]).toEqual(['Criar link', true])
  })

  test('nothing to say takes no room, and only the owner and administrators are told', async () => {
    answers.sharedInvite = { available: true }
    expect(await shown()).toEqual([])
    clearScreen()
    answers.sharedInvite = has('l1')
    card(new InviteRights(inviter))
    expect(await shown()).toEqual([])
    card(new InviteRights(owner).within(true))
    expect(of(await shown(), 'SoftButton').map((p) => p.props.title)).toEqual(['Desligar link'])
  })

  test('signed out, nothing stays: not the link, not a question', async () => {
    await off()
    change({ phase: 'signedOut' })
    expect(await shown()).toEqual([])
  })
})

describe('the open invites', () => {
  const rights = new InviteRights(owner)
  const card = (r = rights) => {
    screen = h(InvitesCard, { rights: r })
  }
  const cancel = async () => {
    only(await shown(), 'SoftButton', 'Cancelar convite').props.onClick!()
    return only(await shown(), 'Confirm').props as { onConfirm: () => void; onDismiss: () => void; title: string }
  }
  /** As Confirm does with a tap. */
  const confirm = (ask: Awaited<ReturnType<typeof cancel>>) => {
    ask.onDismiss()
    ask.onConfirm()
  }
  beforeEach(() => {
    card()
    answers.openInvites = [row('A')]
    answers.peopleAndRoles = team('Ana')
  })

  test('are read again at the news of them', async () => {
    await shown()
    answers.openInvites = [row('A2', { name: 'Bia' })]
    change({ invitesRevision: 1 })
    expect(texts(await shown())).toContain('Bia')
  })

  test('cancelling asks first, and takes that one back once', async () => {
    answers.openInvites = [[row('A')], [row('A')], []] as unknown as Answer[]
    const ask = await cancel()
    expect(ask.title).toBe('Cancelar o convite pra Júlia?')
    expect(methods()).not.toContain('revokeInvite')
    confirm(ask)
    confirm(ask) // two taps
    const all = await shown()
    expect(asked.filter((a) => a.method === 'revokeInvite').map((a) => a.params)).toEqual([{ id: 'A' }])
    expect(of(all, 'Confirm')).toEqual([])
    expect(texts(all)).toContain('Nenhum convite pendente.')
    expect(phone.store.problem).toBeNull()
  })

  test('one renewed meanwhile: the person hears that nothing was cancelled, and sees the one there is now', async () => {
    answers.openInvites = [[row('A')], [row('A')], [row('A2', { name: 'Júlia, de novo' })]] as unknown as Answer[]
    answers.revokeInvite = no(false, 'not-found')
    confirm(await cancel())
    const all = await shown()
    expect(phone.store.problem).toMatch(/^Nada foi cancelado/)
    expect(texts(all)).toContain('Júlia, de novo')
    expect(only(all, 'SoftButton', 'Cancelar convite').props.enabled).toBe(true)
  })

  const DOUBT = 'Não deu para saber se deu certo. Confira a lista antes de tentar de novo.'

  test('cancelled with its answer lost: off the list, nothing is said', async () => {
    answers.openInvites = [[row('A')], [row('A')], []] as unknown as Answer[]
    answers.revokeInvite = no(true)
    confirm(await cancel())
    expect(texts(await shown())).toContain('Nenhum convite pendente.')
    expect(phone.store.problem).toBeNull()
  })

  test('cancelled with its answer lost, and someone came in by it: the person hears who', async () => {
    answers.openInvites = [[row('A')], [row('A')], []] as unknown as Answer[]
    answers.revokeInvite = no(true)
    answers.peopleAndRoles = [team('Ana'), team('Ana', 'Rui', 'Lia')]
    confirm(await cancel())
    await shown()
    expect(phone.store.problem).toBe('Este convite já não está aberto. Quem entrou depois que você pediu para cancelar: Rui, Lia.')
  })

  test('with the list lost too, it is a doubt', async () => {
    answers.openInvites = [[row('A')], [row('A')], no(true)] as unknown as Answer[]
    answers.revokeInvite = no(true)
    confirm(await cancel())
    await shown()
    expect(phone.store.problem).toBe(DOUBT)
  })

  test('cancelled again after a lost answer: it is closed, and no one says that nothing was cancelled', async () => {
    answers.revokeInvite = [no(true), no(false, 'not-found')]
    confirm(await cancel())
    await shown()
    expect(phone.store.problem).toBe(DOUBT)
    confirm(await cancel())
    await shown()
    expect(phone.store.problem).toMatch(/^Este convite já não está aberto/)
  })

  test('each link comes on its own, and closing one twice does not lose the next', async () => {
    answers.openInvites = [row('A'), row('B', { name: 'Bia' })]
    answers.renewInvite = [made('A2'), made('B2', CODE.replace('A', 'B'))]
    for (const again of of(await shown(), 'SoftButton', 'Gerar outro link')) again.props.onClick!()
    let all = await shown()
    expect(only(all, 'QRCode').props.value).toBe(LINK)
    const close = only(all, 'Sheet').props.onDismiss!
    close()
    close()
    all = await shown()
    expect(only(all, 'QRCode').props.value).toBe(LINK.replace('=A', '=B'))
    only(all, 'Sheet').props.onDismiss!()
    expect(links(await shown())).toBe(0)
  })

  test('a link made here goes with the right to make it', async () => {
    answers.renewInvite = made('A2')
    only(await shown(), 'SoftButton', 'Gerar outro link').props.onClick!()
    expect(links(await shown())).toBe(3)
    card(new InviteRights(inviter).within(true))
    expect(links(await shown())).toBe(0)
  })

  test('a screen reader hears whose invite each button is about', async () => {
    answers.openInvites = [row('A'), row('B', { name: null, email: 'bia@example.com' })]
    expect(of(await shown(), 'SoftButton').map((p) => p.props.label)).toEqual([
      'Gerar outro link: Júlia', 'Cancelar convite: Júlia', 'Gerar outro link: bia@example.com', 'Cancelar convite: bia@example.com',
    ])
  })

  test('one whose code can not go says to make another link, to whoever may', async () => {
    const pills = (all: Piece[]) => of(all, 'Pill').map((p) => p.props.text)
    const lines = (all: Piece[]) => texts(all).filter((text): text is string => typeof text === 'string' && text.startsWith('Membro · '))
    const why = 'Este link pede um código por e-mail, e este servidor não está enviando e-mail'
    answers.openInvites = [row('A', { needsAnother: true, mail: 'failed' }), row('B', { needsAnother: true, canRenew: false }), row('C', { mail: 'sent' })]
    let all = await shown()
    expect(pills(all)).toEqual(['Precisa de outro link', 'Precisa de outro link'])
    expect(lines(all).map((line) => line.split(' · ').at(-1))).toEqual([`${why}. Gere outro link`, why, 'E-mail enviado'])
    expect(of(all, 'SoftButton', 'Gerar outro link')).toHaveLength(2)
    // A server that makes no other: neither the button nor the promise of it.
    change({ serves: (m: string) => m !== 'renewInvite' })
    all = await shown()
    expect(lines(all).map((line) => line.split(' · ').at(-1))).toEqual([why, why, 'E-mail enviado'])
    expect(of(all, 'SoftButton', 'Gerar outro link')).toHaveLength(0)
  })

  test('an expired one says so first, and nothing of its email', async () => {
    answers.openInvites = [row('A', { expired: true, needsAnother: true }), row('B', { expired: true, mail: 'failed' }), row('C', { mail: 'failed' })]
    const all = await shown()
    expect(of(all, 'Pill').map((p) => p.props.text)).toEqual(['Vencido', 'Precisa de outro link', 'Vencido', 'Envio não confirmado'])
    expect(texts(all).filter((text) => String(text).includes('confirmar o envio'))).toHaveLength(1)
  })

  test('the marks go together below a title that leaves no room for them, and are read after it', async () => {
    const long = 'maria.fernanda.albuquerque@comercial.example.com'
    answers.openInvites = [row('A', { name: long, expired: true, needsAnother: true })]
    const all = await shown()
    const name = only(all.filter((p) => p.type === 'Text' && p.props.children === long), 'Text')
    const [first, second] = of(all, 'Pill')
    const marks = first?.within.at(-1)
    expect(second?.within.at(-1)).toBe(marks)
    // Both wrap: the marks as one thing beside the title, and one mark after the other where they are.
    expect([name.within.at(-1)?.type, marks?.type]).toEqual(['Flow', 'Flow'])
    expect(marks?.within.at(-1)).toBe(name.within.at(-1))
    // The title asks for the room its words need, so it's the marks that go down, never the words that break to fit beside them.
    const style = Object.assign({}, ...(name.props.style as object[])) as Record<string, unknown>
    expect([style.flexGrow, style.flex, style.flexBasis]).toEqual([1, undefined, undefined])
    expect(all.indexOf(name)).toBeLessThan(all.indexOf(first!))
  })

  test('one with no marks leaves no empty line under its title', async () => {
    answers.openInvites = [row('A')]
    expect(of(await shown(), 'Flow')).toHaveLength(1)
  })

  test('signed out, nothing stays: not the list, not a link, not a question', async () => {
    answers.renewInvite = made('A2')
    only(await shown(), 'SoftButton', 'Gerar outro link').props.onClick!()
    await shown()
    await cancel()
    change({ phase: 'signedOut' })
    const all = await shown()
    expect([links(all), of(all, 'Confirm').length, of(all, 'SoftButton').length]).toEqual([0, 0, 0])
  })
})
