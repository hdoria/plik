import { createElement as h } from 'react'
import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest'
import { type AttachedFile, calledBy, fileOffer } from '../../core/AgentFiles'
import type { PendingSend } from '../../app/Offline'
import { ComputerBook } from '../../core/Computers'
import { Agent, Conversation } from '../../core/Models'
import { Composer } from '../TalkComposer'
import { clearScreen, onScreen, type Piece, waits } from './onScreen'

/** The field with a file attached: when the option to send it to the agents shows, and what its answer lasts for. */
const phone = vi.hoisted(() => ({ store: {} as Record<string, unknown>, copied: [] as string[], stops: 0 }))
vi.mock('react', async (original) => ({ ...(await original<object>()), ...(await import('./onScreen')).hooks }))
vi.mock('react-native', () => ({
  Animated: { View: 'Animated.View', Value: class { setValue() {} }, loop: () => ({ start() {}, stop() {} }), sequence: () => null, timing: () => null },
  Easing: { bezier: () => null }, Pressable: 'Pressable', ScrollView: 'ScrollView', Text: 'Text', TextInput: 'TextInput', View: 'View',
}))
vi.mock('expo-clipboard', () => ({ setStringAsync: async (text: string) => { phone.copied.push(text) } }))
vi.mock('expo-image', () => ({ Image: 'Image' }))
const renderPhoto = vi.hoisted(() => vi.fn())
vi.mock('expo-image-manipulator', () => ({ ImageManipulator: { manipulate: () => ({ renderAsync: renderPhoto }) } }))
vi.mock('expo-image-picker', () => ({ launchImageLibraryAsync: async () => ({ canceled: false, assets: [{ uri: 'photo' }] }) }))
const bytes = vi.hoisted(() => vi.fn<() => Promise<Uint8Array>>())
const pickDocuments = vi.hoisted(() => vi.fn(async () => ({ canceled: false, assets: [{ name: 'large', uri: 'file:///large' }] })))
vi.mock('expo-document-picker', () => ({ getDocumentAsync: pickDocuments }))
vi.mock('expo-file-system', () => ({ File: class { bytes = bytes } }))
vi.mock('../../app/ReadAloud', () => ({ stopReading: () => {} }))
const shown = vi.hoisted(() => ({ now: true }))
vi.mock('../../app/Nav', () => ({ useTabShown: () => shown.now }))
vi.mock('../../app/Store', () => ({ Refusal: class {}, useStore: () => phone.store }))
vi.mock('../../ui/Components', () => ({ AgentFace: 'AgentFace', PersonFace: 'PersonFace' }))
vi.mock('../../ui/Design', () => ({ Field: 'Field', Icon: 'Icon', Icons: { AutoMirrored: { Rounded: {} }, Rounded: {} } }))
vi.mock('../../ui/L10n', () => ({ t: (x: string, ...args: unknown[]) => args.reduce<string>((text, a) => text.replace(/%@|%lld/, String(a)), x) }))
vi.mock('../../ui/Scaffolds', () => ({ Confirm: 'Confirm' }))
vi.mock('../../ui/Theme', () => ({ alpha: () => '', body: () => ({}), useTheme: () => ({}) }))
vi.mock('../Chat', () => ({
  AnimatedVisibility: 'AnimatedVisibility', DropdownMenu: 'DropdownMenu', MenuItem: 'MenuItem', Spinner: 'Spinner',
  useHapticFeedback: () => ({ performHapticFeedback: () => {} }),
}))
vi.mock('../TalkDictation', () => ({ rememberDictation: () => ({ stop: () => { phone.stops++ }, listening: false, problem: null }) }))

const file = (name: string, text: string) => ({ name, mime: '', data: Buffer.from(text).toString('base64'), size: text.length, thumbnail: null })
const PDF = file('a.pdf', '%PDF-1.4')
const NOTES = file('a.txt', 'only notes, no more')

let docs: (typeof PDF)[]
let computing: string[]
let reads: boolean
let keepAsking: ReturnType<typeof vi.fn>
const enqueue = vi.fn<(...sent: unknown[]) => boolean>()
beforeEach(() => {
  clearScreen()
  shown.now = true
  docs = [PDF]
  computing = []
  reads = false
  keepAsking = vi.fn(() => () => {})
  enqueue.mockReset().mockReturnValue(true)
  const agents = ['Lia', 'Bob', 'Eva'].map((name) => Agent.decode({ id: name.toLowerCase(), name, handle: name.toLowerCase() }))
  const rooms: Record<string, Conversation> = {
    c: Conversation.decode({ id: 'c', kind: 'channel', name: 'team', members: [] }),
    d: Conversation.decode({ id: 'd', kind: 'dm', name: 'lia' }),
    e: Conversation.decode({ id: 'e', kind: 'dm', name: 'lia' }),
  }
  phone.store = {
    canCompose: () => phone.store.phase !== 'signedOut' && !phone.store.lost,
    draftVisit: () => String(phone.store.sessionVisit), draft: () => '', draftsLoaded: true, keepDraft: () => {}, keepMedia: () => {}, people: [], team: agents, phase: 'live',
    offline: { draft: () => ({ images: [], docs }), pending: [] },
    conversation: (id: string) => rooms[id], title: () => '', computers: { keepAsking }, enqueue,
    fileOffer: (text: string, id: string, files: AttachedFile[]) =>
      fileOffer(text, files, calledBy(text, rooms[id]!, agents, true), (a) => computing.includes(a.id), reads),
  }
})

const draw = (conversationId = 'c', thread: string | null = null): Piece[] => onScreen(h(Composer, { conversationId, thread }))
const box = (all = draw()) => all.find((p) => (p.props as { accessibilityRole?: string }).accessibilityRole === 'checkbox')?.props as
  | { accessibilityHint: string; accessibilityState: { checked: boolean }; onPress: () => void } | undefined
const ticked = (all = draw()) => box(all)?.accessibilityState.checked
const said = (all = draw()) => all.filter((p) => p.type === 'Text').map((p) => p.props.children)
const type = (text: string, ...where: Parameters<typeof draw>) => draw(...where).find((p) => p.type === 'Field')!.props.onValueChange!(text)
const labelled = (label: string, all = draw()) => all.find((p) => (p.props as { accessibilityLabel?: string }).accessibilityLabel === label)!.props

/** What the person is asked, over the screen. */
const asks = (all = draw()): (string | undefined)[][] => all.filter((p) => p.type === 'Confirm').map(({ props }) => [props.title, props.message, props.action])
/** Answers it: it goes, and a yes does what it asks about. */
const answer = (yes: boolean, all = draw()): void => {
  const { onConfirm, onDismiss } = all.find((p) => p.type === 'Confirm')!.props
  onDismiss!()
  if (yes) onConfirm!()
}

const ONE = 'Enviar imagens e PDFs para Lia'
const CLEARED = 'Mudou quem receberia os arquivos ou o que pode ir, e a opção de enviar os arquivos foi desmarcada.'
const HINT = 'Vão para o serviço de IA só com esta mensagem, nunca com as anteriores.'

test.each(['connecting', 'offline'])('a chat can queue text and files before its first snapshot: %s', (phase) => {
  const keepDraft = vi.fn()
  Object.assign(phone.store, { phase, conversation: () => null, keepDraft })
  type('waiting')
  const field = draw()
  expect(keepDraft).toHaveBeenCalledWith('waiting', 'c', null)
  labelled('Enviar', field).onPress!()
  expect(enqueue).toHaveBeenCalledWith('c', null, 'waiting', { images: [], docs: [PDF] }, null)
})

test.each(['signed out', 'conversation lost'])('a redraw cannot reopen the attachment field after access ends: %s', (reason) => {
  const draft = vi.fn(() => '')
  const conversation = phone.store.conversation
  Object.assign(phone.store, { sessionVisit: 1, draft })
  expect(draw().some((p) => p.type === 'Field')).toBe(true)
  draft.mockClear()
  if (reason === 'signed out') Object.assign(phone.store, { phase: 'signedOut', sessionVisit: 2 })
  else Object.assign(phone.store, { lost: true, conversation: () => null })
  expect(draw()).toHaveLength(0)
  expect(draft).not.toHaveBeenCalled()
  Object.assign(phone.store, { phase: 'offline', lost: false, conversation })
  expect(draw().some((p) => p.type === 'Field')).toBe(true)
})

test('the first snapshot can rule out the chat before the field saves', () => {
  const keepDraft = vi.fn()
  const keepMedia = vi.fn()
  Object.assign(phone.store, { conversation: () => null, draft: () => 'pending', keepDraft, keepMedia })
  waits(() => { phone.store.lost = true })
  const previous = draw()
  labelled('Enviar', previous).onPress!()
  expect([keepDraft.mock.calls, keepMedia.mock.calls, enqueue.mock.calls]).toEqual([[], [], []])
})

test('a late sign-out between drawing and saving drops the previous text, files and send', () => {
  const keepDraft = vi.fn()
  const keepMedia = vi.fn()
  Object.assign(phone.store, { sessionVisit: 1, draft: () => 'old', keepDraft, keepMedia })
  waits(() => { phone.store.sessionVisit = 2 })
  const previous = draw()
  labelled('Enviar', previous).onPress!()
  expect([keepDraft.mock.calls, keepMedia.mock.calls, enqueue.mock.calls]).toEqual([[], [], []])

  docs = [NOTES]
  phone.store.draft = () => ''
  type('new')
  draw()
  expect(keepDraft).toHaveBeenLastCalledWith('new', 'c', null)
  expect(keepMedia).toHaveBeenLastCalledWith('c', null, { images: [], docs: [NOTES] })
})

test.each(['active', 'new visit', 'signed out', 'conversation lost', 'access restored'])('a large file read requires the same visit and access: %s', async (state) => {
  let work: Promise<void> | undefined
  const upload = vi.fn(async () => 'path')
  Object.assign(phone.store, { sessionVisit: 1, upload, launch: (run: () => Promise<void>) => { work = run() } })
  bytes.mockImplementationOnce(async () => {
    if (state === 'new visit') phone.store.sessionVisit = 2
    if (state === 'signed out') phone.store.phase = 'signedOut'
    if (state === 'conversation lost') Object.assign(phone.store, { lost: true, conversation: () => null })
    if (state === 'access restored') phone.store.draftVisit = () => 'returned'
    return new Uint8Array(21 * 1024 * 1024)
  })
  const menu = draw().find((p) => p.props.title === 'Arquivo')!.props as { onClick: () => void }
  menu.onClick()
  await work
  expect(upload).toHaveBeenCalledTimes(state === 'active' ? 1 : 0)
})

test('a photo that finishes after the conversation returns cannot report an error there', async () => {
  let work: Promise<void> | undefined
  phone.store.launch = (run: () => Promise<void>) => { work = run() }
  renderPhoto.mockImplementationOnce(async () => {
    phone.store.draftVisit = () => 'returned'
    throw new Error('photo unavailable')
  })
  const menu = draw().find((p) => p.props.title === 'Fotos')!.props as { onClick: () => void }
  menu.onClick()
  await work
  expect(renderPhoto).toHaveBeenCalledOnce()
  expect(phone.store.problem).toBeUndefined()
})

test('an upload reply cannot add a path to a conversation that went and came back', async () => {
  let work: Promise<void> | undefined
  const keepDraft = vi.fn()
  const upload = vi.fn(async () => {
    phone.store.draftVisit = () => 'returned'
    return 'old path'
  })
  Object.assign(phone.store, { keepDraft, upload, launch: (run: () => Promise<void>) => { work = run() } })
  pickDocuments.mockResolvedValueOnce({ canceled: false, assets: [{ name: 'first', uri: 'file:///first' }, { name: 'next', uri: 'file:///next' }] })
  bytes.mockClear().mockResolvedValueOnce(new Uint8Array(21 * 1024 * 1024))
  const menu = draw().find((p) => p.props.title === 'Arquivo')!.props as { onClick: () => void }
  menu.onClick()
  await work
  expect(upload).toHaveBeenCalledOnce()
  expect(bytes).toHaveBeenCalledOnce()
  const field = draw().find((p) => p.type === 'Field')!
  expect(field.props.value).toBe('')
  expect(keepDraft.mock.calls.every(([value]) => value === '')).toBe(true)
})

describe('a message that didn’t go', () => {
  let item: PendingSend
  const removePending = vi.fn()
  const retryPending = vi.fn()
  const field = (): string | undefined => draw().find((p) => p.type === 'Field')!.props.value
  /** Taps the button with these words, beside the message. */
  const tap = (words: string): void => {
    const button = draw().filter((p) => p.props.onPress).find((p) => draw().some((x) => x.props.children === words && x.within.at(-1)?.props.onPress?.toString() === p.props.onPress!.toString()))
    button!.props.onPress!()
  }
  beforeEach(() => {
    docs = []
    item = { id: 'p', conversation: 'c', thread: null, text: 'read', images: [], docs: [PDF], created: 1, state: 'failed' }
    phone.store.offline = { draft: () => ({ images: [], docs }), pending: [item] }
    removePending.mockReset()
    phone.store.removePending = removePending
    retryPending.mockReset()
    phone.store.retryPending = retryPending
  })

  test('goes back to the field at once when it certainly didn’t', () => {
    expect(said()).toContain('Não enviado')
    tap('Editar')
    expect([asks(), field()]).toEqual([[], 'read'])
    expect(removePending).toHaveBeenCalledWith(item)
  })

  test('in doubt says so, and warns that it may be in the conversation before it goes back to the field', () => {
    item.doubt = true
    expect(said()).toContain('Sem confirmação')
    expect(said()).not.toContain('Não enviado')
    tap('Editar')
    expect(asks()).toEqual([['Esta mensagem pode já estar na conversa', 'Confira a conversa antes. Editada, ela vai como outra mensagem.', 'Editar']])
    expect([field(), removePending.mock.calls]).toEqual(['', []])
    answer(true)
    expect([asks(), field()]).toEqual([[], 'read'])
    expect(removePending).toHaveBeenCalledWith(item)
  })

  test('goes again at once, and in doubt for longer than the server remembers it only after a warning', () => {
    tap('Tentar novamente')
    Object.assign(item, { doubt: true, created: Date.now() })
    tap('Tentar novamente')
    expect([asks(), retryPending.mock.calls]).toEqual([[], [[item], [item]]])
    item.created -= 7 * 24 * 60 * 60_000
    tap('Tentar novamente')
    expect(retryPending).toHaveBeenCalledTimes(2)
    expect(asks()).toEqual([['Esta mensagem pode já estar na conversa', 'Confira a conversa antes. Enviada de novo agora, ela pode aparecer duas vezes.', 'Tentar novamente']])
    answer(true)
    expect(retryPending).toHaveBeenLastCalledWith(item, true)
  })

  test('in doubt takes the place of nothing written while the person read the warning', () => {
    item.doubt = true
    tap('Editar')
    type('something else')
    draw()
    answer(true)
    expect([field(), removePending.mock.calls]).toEqual(['something else', []])
  })

  test.each([
    ['is going again', () => { item.state = 'sending' }],
    ['went', () => { (phone.store.offline as { pending: unknown[] }).pending = [] }],
  ])('in doubt stays out of the field when it %s while the person read the warning', (_what, meanwhile) => {
    item.doubt = true
    tap('Editar')
    meanwhile()
    answer(true)
    expect([field(), removePending.mock.calls]).toEqual(['', []])
  })

  test('is thrown away only once the person said so', () => {
    tap('Descartar')
    expect(asks()).toEqual([['Descartar mensagem?', undefined, 'Descartar']])
    answer(false)
    expect([asks(), removePending.mock.calls]).toEqual([[], []])
    tap('Descartar')
    answer(true)
    expect([asks(), removePending.mock.calls]).toEqual([[], [[item]]])
  })
})

describe('the option to send the files', () => {
  test('explains ZIP contents before permission', () => {
    docs = [{ ...PDF, name: 'report.zip', data: 'UEs=' }]
    type('@lia read')
    expect(ticked()).toBe(false)
    expect(box()?.accessibilityHint).toContain('o conteúdo em texto')
    expect(said()).toContain('Enviar imagens, PDFs e o conteúdo dos ZIPs para Lia')
    box()?.onPress()
    expect(ticked()).toBe(true)
  })

  test('shows once an agent is called, off, and says who gets them', () => {
    expect(box()).toBeUndefined()
    type('@lia read')
    expect(ticked()).toBe(false)
    expect(said()).toContain(ONE)
    expect(said()).not.toContain(HINT)
    // A screen reader says it before the person chooses.
    expect(box()!.accessibilityHint).toBe(HINT)
    box()!.onPress()
    expect(ticked()).toBe(true)
    expect(said()).toContain(HINT)
    type('@lia @bob @eva read')
    expect(said()).toContain('Enviar imagens e PDFs para Lia, Bob e Eva')
  })

  test('off, sends the files with no leave', () => {
    type('@lia read')
    labelled('Enviar').onPress!()
    expect(enqueue).toHaveBeenCalledWith('c', null, '@lia read', { images: [], docs }, null)
  })

  test('on, sends what was ticked, in a thread too, and only with that message', () => {
    type('@lia read', 'c', 'root')
    box(draw('c', 'root'))!.onPress()
    labelled('Enviar', draw('c', 'root')).onPress!()
    expect(enqueue).toHaveBeenCalledWith('c', 'root', '@lia read', { images: [], docs }, { any: false, to: ['lia'] })
    type('@lia thanks', 'c', 'root')
    expect(box(draw('c', 'root'))).toBeUndefined()
  })

  test('is taken back by another agent, and doesn’t return with the first', () => {
    type('@lia read')
    box()!.onPress()
    type('@lia read it all')
    expect(ticked()).toBe(true)
    type('@lia @bob read')
    expect(ticked()).toBe(false)
    type('@lia read')
    expect(ticked()).toBe(false)
  })

  test('is taken back by leaving the screen, for another tab or one over it', () => {
    type('@lia read')
    box()!.onPress()
    expect(ticked()).toBe(true)
    shown.now = false
    draw()
    shown.now = true
    expect(ticked()).toBe(false)
  })

  test('is taken back by other files', () => {
    docs = [NOTES, PDF]
    type('@lia read')
    box()!.onPress()
    expect(ticked()).toBe(true)
    labelled('Tirar o arquivo').onPress!()
    expect(ticked()).toBe(false)
  })

  test('is taken back when the agent’s computer comes or goes, and says each', () => {
    type('@lia read')
    expect(keepAsking).toHaveBeenCalledTimes(1)
    box()!.onPress()
    computing = ['lia']
    expect(ticked()).toBe(false)
    expect(said()).toContain('Enviar os arquivos para Lia')
    box()!.onPress()
    expect(said()).toContain('Vão para o computador do agente só com esta mensagem. O serviço de IA recebe as imagens, os PDFs e o que o agente ler nos outros arquivos.')
    computing = []
    expect(ticked()).toBe(false)
  })

  test('says that only one of several agents runs code, when they have a computer', () => {
    computing = ['lia', 'bob']
    type('@lia @bob read')
    expect(said()).toContain('Enviar os arquivos para Lia e Bob. Só um por vez roda código')
    expect(box()!.accessibilityHint).toBe('Vão para o computador dos agentes só com esta mensagem. Enquanto um usa, o outro responde sem rodar código. O serviço de IA recebe as imagens, os PDFs e o que eles lerem nos outros arquivos.')
    computing = ['lia']
    expect(said()).toContain('Enviar imagens e PDFs para Lia e Bob')
  })

  describe('with documents, where the server reads them', () => {
    const DOC = file('report.docx', 'PK made up')
    const READ = 'O serviço de IA recebe, só com esta mensagem, as imagens, os PDFs e o texto dos arquivos Word, das planilhas, dos CSV e dos arquivos de texto. Outros tipos só abrem em agente com computador.'
    const MIXED = 'Só com esta mensagem, os agentes com computador recebem lá todos os arquivos. Os outros recebem as imagens, os PDFs e o texto dos arquivos Word, das planilhas, dos CSV e dos arquivos de texto. O serviço de IA recebe tudo isso e o que os agentes lerem no computador.'
    beforeEach(() => { reads = true; docs = [DOC] })

    test('starts off, says what goes and sends what was ticked', () => {
      type('@lia read')
      expect(ticked()).toBe(false)
      expect(said()).toContain('Enviar os arquivos para Lia')
      expect(box()!.accessibilityHint).toBe(READ)
      box()!.onPress()
      expect(said()).toContain(READ)
      labelled('Enviar').onPress!()
      expect(enqueue).toHaveBeenCalledWith('c', null, '@lia read', { images: [], docs }, { any: true, to: ['lia'], there: [] })
    })

    test('says what each gets when some have a computer, and is taken back when one gets or loses it', () => {
      computing = ['lia']
      type('@lia @bob @eva read')
      expect(said()).toContain('Enviar os arquivos para Lia, Bob e Eva')
      expect(box()!.accessibilityHint).toBe(MIXED)
      box()!.onPress()
      expect(ticked()).toBe(true)
      computing = ['lia', 'bob']
      expect(ticked()).toBe(false)
      expect(said()).toContain(CLEARED)
      expect(said()).toContain('Enviar os arquivos para Lia, Bob e Eva. Só um por vez roda código')
      box()!.onPress()
      computing = ['bob']
      expect(ticked()).toBe(false)
      box()!.onPress()
      computing = []
      expect(ticked()).toBe(false)
      expect(box()!.accessibilityHint).toBe(READ)
    })

    test('is taken back when the server no longer reads them', () => {
      docs = [DOC, PDF]
      type('@lia read')
      box()!.onPress()
      reads = false
      expect(ticked()).toBe(false)
      expect(said()).toContain(ONE)
      expect(said()).toContain(CLEARED)
    })

    test('says all that goes beside a ZIP', () => {
      docs = [DOC, file('a.zip', 'PK')]
      type('@lia @bob read')
      const zip = 'Só com esta mensagem, o serviço de IA recebe os nomes, os tamanhos e o conteúdo em texto dos arquivos legíveis do ZIP. O ZIP fica fora do computador do agente.'
      const read = `${zip} O serviço de IA também recebe as imagens, os PDFs e o texto dos arquivos Word, das planilhas, dos CSV e dos arquivos de texto.`
      expect(said()).toContain('Enviar os arquivos para Lia e Bob')
      expect(box()!.accessibilityHint).toBe(read)
      computing = ['bob']
      expect(box()!.accessibilityHint).toBe(`${read} Os agentes com computador recebem lá os demais anexos. O serviço de IA recebe o que eles lerem nesses arquivos.`)
    })

    test.each([
      ['too many', [1, 1, 1, 1], 'Até 3 arquivos por mensagem vão para o agente.'],
      ['one too big', [5.1], 'Cada arquivo enviado ao agente pode ter até 5 MB.'],
      ['too much in all', [3, 3, 3], 'Os arquivos enviados ao agente somam no máximo 8 MB.'],
    ])('gives way to the reason when there are %s', (_what, sizes, reason) => {
      docs = sizes.map((mb) => ({ ...DOC, size: mb * 1024 * 1024 }))
      type('@lia read')
      expect(box()).toBeUndefined()
      expect(said()).toContain(reason)
    })
  })

  test('says that it went when someone else changed what could go, also once it isn’t there', () => {
    const region = () => draw().find((p) => p.type === 'View' && (p.props as { accessibilityLiveRegion?: string }).accessibilityLiveRegion === 'polite')
    type('@lia read')
    // There before it speaks, or a screen reader says nothing.
    expect(region()).toBeDefined()
    box()!.onPress()
    expect(said()).not.toContain(CLEARED)
    computing = ['lia']
    expect(said()).toContain(CLEARED)
    expect(draw().find((p) => p.type === 'Text' && p.props.children === CLEARED)!.within.some((p) => (p.props as { accessibilityLiveRegion?: string }).accessibilityLiveRegion === 'polite')).toBe(true)
    type('@lia read it')
    expect(said()).toContain(CLEARED)
    box()!.onPress()
    expect(said()).not.toContain(CLEARED)
    const offered = phone.store.fileOffer
    phone.store.fileOffer = () => null
    expect(box()).toBeUndefined()
    expect(said()).toContain(CLEARED)
    phone.store.fileOffer = offered
    expect(ticked()).toBe(false)
    labelled('Enviar').onPress!()
    expect(said()).not.toContain(CLEARED)
  })

  test.each([
    ['wrote for another agent', () => type('@lia @bob read')],
    ['took the words away', () => type('')],
    ['took the tick away', () => box()!.onPress()],
    ['left the screen', () => { shown.now = false; draw(); shown.now = true }],
  ])('says nothing of it to whoever %s', (_what, change) => {
    type('@lia read')
    box()!.onPress()
    expect(ticked()).toBe(true)
    change()
    expect(ticked()).not.toBe(true)
    expect(said()).not.toContain(CLEARED)
  })

  test('sends nothing when what it says changed after the last drawing', () => {
    type('@lia read')
    box()!.onPress()
    const { onPress } = labelled('Enviar')
    computing = ['lia']
    onPress!()
    expect(enqueue).toHaveBeenCalledWith('c', null, '@lia read', { images: [], docs }, null)
  })

  test('given in a conversation, isn’t given in another with the same agent', () => {
    type('read', 'd')
    box(draw('d'))!.onPress()
    expect(ticked(draw('d'))).toBe(true)
    expect(ticked(draw('e'))).toBe(false)
    expect(ticked(draw('d'))).toBe(false)
  })

  test.each([
    ['too many', [1, 1, 1, 1], 'Até 3 imagens e PDFs por mensagem vão para o agente.'],
    ['one too big', [5.1], 'Cada imagem ou PDF enviado ao agente pode ter até 5 MB.'],
    ['too much in all', [3, 3, 3], 'As imagens e os PDFs enviados ao agente somam no máximo 8 MB.'],
  ])('gives way to the reason when there are %s', (_what, sizes, reason) => {
    docs = sizes.map((mb) => ({ ...PDF, size: mb * 1024 * 1024 }))
    type('@lia read')
    expect(box()).toBeUndefined()
    expect(said()).toContain(reason)
  })

  test('is not offered for a file the server would leave in the chat, nor without words', () => {
    docs = [NOTES]
    type('@lia read')
    expect(box()).toBeUndefined()
    clearScreen()
    docs = [PDF]
    expect(box(draw('d'))).toBeUndefined()
  })
})

describe('with a file attached, while the network loses who has a computer', () => {
  const silence = Object.assign(new Error('silence'), { offline: true })
  let asked: { answer: (json: string[]) => void; lose: () => void }[]
  const wait = (ms: number): Promise<unknown> => vi.advanceTimersByTimeAsync(ms)
  const lose = async (): Promise<void> => {
    asked.at(-1)!.lose()
    await wait(0)
  }
  const say = async (ids: string[]): Promise<void> => {
    asked.at(-1)!.answer(ids)
    await wait(0)
  }
  const ANY = 'Enviar os arquivos para Lia'

  beforeEach(() => {
    vi.useFakeTimers()
    docs = [NOTES]
    asked = []
    const book = new ComputerBook({
      isAdmin: false,
      serves: () => true,
      request: () => new Promise((answer, fail) => { asked.push({ answer, lose: () => fail(silence) }) }),
    }, () => {})
    const rooms = phone.store.conversation as (id: string) => Conversation
    Object.assign(phone.store, {
      computers: book,
      // As the Store has it.
      fileOffer: (text: string, id: string, files: AttachedFile[]) =>
        fileOffer(text, files, calledBy(text, rooms(id), phone.store.team as Agent[], true), (a) => book.stillOpens(a), reads && book.stands),
    })
  })
  afterEach(() => { vi.useRealTimers() })

  test.each([['the first time', [1000]], ['three times', [1000, 3000, 9000]]])('%s, the option comes with the answer, and the person attaches nothing again', async (_what, waits) => {
    type('@lia read')
    for (const ms of waits) {
      await lose()
      expect(box()).toBeUndefined()
      await wait(ms)
    }
    await say(['lia'])
    expect(said()).toContain(ANY)
    box()!.onPress()
    labelled('Enviar').onPress!()
    expect(enqueue).toHaveBeenCalledWith('c', null, '@lia read', { images: [], docs }, { any: true, to: ['lia'] })
  })

  test.each([
    ['the file is taken away', () => { labelled('Tirar o arquivo').onPress!(); draw() }],
    ['the message goes', () => { type('@lia read'); labelled('Enviar').onPress!(); draw() }],
    ['the conversation closes', () => { onScreen(null) }],
  ])('it is not asked again once %s', async (_what, ends) => {
    draw()
    await lose()
    ends()
    await wait(600_000)
    expect(asked).toHaveLength(1)
  })

  test('goes on with another file beside it, and with one of two taken away', async () => {
    docs = [NOTES, PDF]
    draw()
    await lose()
    labelled('Tirar o arquivo').onPress!()
    draw()
    await wait(1000)
    expect(asked).toHaveLength(2)
  })

  test('what the person ticked stays so, until nobody knows any more', async () => {
    type('@lia read')
    await say(['lia'])
    box()!.onPress()
    ;(phone.store.computers as ComputerBook).news()
    for (const ms of [1000, 3000, 9000]) {
      await lose()
      expect(ticked()).toBe(true)
      await wait(ms)
    }
    await say(['lia'])
    expect(ticked()).toBe(true)
    expect(said()).not.toContain(CLEARED)
    ;(phone.store.computers as ComputerBook).news()
    for (const ms of [1000, 3000, 9000]) {
      await lose()
      await wait(ms)
    }
    await lose()
    expect(box()).toBeUndefined()
    expect(said()).toContain(CLEARED)
  })
})

test('two quick taps send once, and the same words can go again later', () => {
  type('@lia read')
  const { onPress } = labelled('Enviar')
  onPress!()
  onPress!()
  expect(enqueue).toHaveBeenCalledTimes(1)
  type('@lia read')
  labelled('Enviar').onPress!()
  expect(enqueue).toHaveBeenCalledTimes(2)
})

test('a message brought back to the field can be sent, and asks again about its files', () => {
  type('@lia read')
  box()!.onPress()
  labelled('Enviar').onPress!()
  const [, , text, media, leave] = enqueue.mock.calls[0]!
  const back = { id: 'p', conversation: 'c', thread: null, text, ...(media as object), leave, state: 'failed' }
  phone.store.offline = { ...(phone.store.offline as object), pending: [back] }
  phone.store.removePending = () => { phone.store.offline = { ...(phone.store.offline as object), pending: [] } }
  const edit = draw().find((p) => p.type === 'Text' && p.props.children === 'Editar')!.within.at(-1)!
  edit.props.onPress!()
  expect(ticked()).toBe(false)
  labelled('Enviar').onPress!()
  expect(enqueue).toHaveBeenLastCalledWith('c', null, '@lia read', { images: [], docs }, null)
})

describe('what was being written in a thread whose first message went', () => {
  let standing: 'gone' | 'here' | 'looking' | 'unsure'
  let kept: { text: string; docs: string[] }
  const field = (): Piece[] => onScreen(h(Composer, { conversationId: 'c', thread: 'r', standing }))
  const button = (words: string): (() => void) | undefined =>
    field().find((p) => p.type === 'Text' && p.props.children === words)?.within.findLast((p) => p.props.onPress !== undefined)?.props.onPress
  const waiting = (more: Partial<PendingSend> = {}): PendingSend => ({ id: 'w', conversation: 'c', thread: 'r', text: 'on its way', images: [], docs: [], created: Date.now(), state: 'failed', ...more })
  beforeEach(() => {
    standing = 'here'
    kept = { text: '', docs: [] }
    phone.copied = []
    phone.store.keepDraft = (text: string) => { kept.text = text }
    phone.store.keepMedia = (_c: string, _t: string, media: { docs: { name: string }[] }) => { kept.docs = media.docs.map((d) => d.name) }
    field().find((p) => p.type === 'Field')!.props.onValueChange!('half a reply')
    field()
  })

  test.each(['gone', 'looking', 'unsure'] as const)('stays in view and can’t be sent: %s', (now) => {
    standing = now
    const all = field()
    expect(all.some((p) => p.type === 'Field')).toBe(false)
    expect(said(all)).toEqual(expect.arrayContaining(['half a reply', 'Não enviado', 'a.pdf']))
    for (const label of ['Enviar', 'Anexar', 'Ditar']) expect(all.some((p) => (p.props as { accessibilityLabel?: string }).accessibilityLabel === label)).toBe(false)
    expect(enqueue).not.toHaveBeenCalled()
    expect(kept).toEqual({ text: 'half a reply', docs: ['a.pdf'] })
  })

  test('is copied, or thrown away once the person said so', () => {
    standing = 'gone'
    field()
    button('Copiar')!()
    expect(phone.copied).toEqual(['half a reply'])
    button('Descartar')!()
    field()
    expect(kept.text).toBe('half a reply')
    expect(asks(field())).toEqual([['Descartar mensagem?', undefined, 'Descartar']])
    answer(true, field())
    field()
    expect(said(field())).toEqual([])
    expect(kept).toEqual({ text: '', docs: [] })
  })

  test('comes back to the field with the message', () => {
    standing = 'gone'
    field()
    standing = 'here'
    expect(field().find((p) => p.type === 'Field')!.props.value).toBe('half a reply')
  })

  test('stops the dictation', () => {
    const before = phone.stops
    standing = 'gone'
    field()
    expect(phone.stops).toBe(before + 1)
  })

  test('leaves one that didn’t go with its words to copy, and no way to send it', () => {
    ;(phone.store.offline as { pending: PendingSend[] }).pending = [waiting()]
    standing = 'gone'
    const words = said(field())
    expect(words).toContain('on its way')
    expect(words).not.toContain('Tentar novamente')
    expect(words).not.toContain('Editar')
    standing = 'unsure'
    expect(said(field())).toContain('Tentar novamente')
  })
})
