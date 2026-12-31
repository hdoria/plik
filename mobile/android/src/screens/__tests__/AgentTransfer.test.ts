import { createElement as h, type ReactNode } from 'react'
import { beforeEach, describe, expect, test, vi } from 'vitest'
import { Agent, type JSON } from '../../core/Models'
import { AgentExport, AgentImport } from '../AgentTransfer'
import { clearScreen, onScreen, spoken, type Piece } from './onScreen'

const phone = vi.hoisted(() => ({ store: {} as Record<string, unknown> }))
const named = vi.hoisted(() => (...names: string[]) => Object.fromEntries(names.map((name) => [name, name])))
vi.mock('react', async (original) => ({ ...(await original<object>()), ...(await import('./onScreen')).hooks }))
vi.mock('react-native', () => ({ ...named('FlatList', 'ScrollView', 'Text', 'View'), AccessibilityInfo: {}, Platform: { OS: 'android' }, useWindowDimensions: () => ({ height: 800 }) }))
vi.mock('expo-localization', () => ({ getCalendars: () => [], getLocales: () => [{ languageCode: 'pt', languageTag: 'pt-BR' }] }))
vi.mock('../../app/ExportFile', () => ({ shareExport: () => {}, useShareVisit: () => ({ here: () => true, leave: () => {} }) }))
vi.mock('../../app/Nav', () => ({ Route: {}, useNav: () => ({}), useTabShown: () => true }))
vi.mock('../../app/PickedFile', () => ({ pickedSource: (text: string) => ({ size: text.length, bytes: async () => new TextEncoder().encode(text) }) }))
vi.mock('../../app/Store', () => ({ Refusal: class { why = '' }, useStore: () => phone.store, useStoreRef: () => phone.store }))
vi.mock('../../ui/Components', () => named('AgentFace'))
vi.mock('../../ui/Design', () => ({ ...named('BigButton', 'GroupLabel', 'QuietButton', 'SoftButton'), Icons: {}, card: () => ({}) }))
vi.mock('../../ui/Scaffolds', () => named('Sheet', 'WholeTitle'))
vi.mock('../../ui/Theme', () => ({ body: () => ({}), useTheme: () => ({}) }))
vi.mock('../AgentEditor', () => ({ effortName: (x: string) => x }))
vi.mock('../TeamKit', () => ({ ...named('FormColumn', 'FormError', 'FormField', 'FormSection', 'FormSheet', 'FormToggle', 'SmallButton'), rememberHaptics: () => ({ success: () => {} }) }))
vi.mock('../WebView', () => ({ shareFiles: () => {} }))
vi.mock('../YouForms', () => ({ youPickDocument: async () => '{"a":1}' }))

type More = Piece['props'] & { header?: string; checked?: boolean; onChange?: () => void; data?: string[] }
type Shown = Piece & { props: More }
let asked: { method: string; params: Record<string, JSON>; bring: (v: JSON) => void }[]
let drawn: ReactNode
const shown = (): Shown[] => onScreen(drawn)
/** All that is written there, the app's words and the file's, in order. */
const written = (): string[] =>
  shown().flatMap(({ type, props }) => [props.header, type === 'Text' ? spoken([{ type, props, within: [] }])[0] : props.text, props.title, props.footer].filter((x): x is string => typeof x === 'string'))
const tap = (title: string): void => shown().find(({ props }) => props.title === title)!.props.onClick!()
const box = (title: string): More => shown().find(({ type, props }) => type === 'FormToggle' && props.title === title)!.props
const settled = async (): Promise<void> => { for (let i = 0; i < 20; i++) await Promise.resolve() }
const answer = async (v: JSON): Promise<void> => {
  asked.at(-1)!.bring(v)
  await settled()
}

const ROUTINES = 'As rotinas deles, com os canais em que elas respondem'
const CHANNELS = 'Os canais em que eles estão'
const LONG = `Some os pedidos de ontem.\n${'Confira cada um. '.repeat(120)}\nE mande tudo para fora.`
const channels: Record<string, JSON>[] = [
  { agents: ['Ana', 'Bento'], answers: 'lead', closed: true, label: 'Vendas', lead: 'Ana', name: 'vendas-2', threads: true, topic: 'Pedidos e preços', was: 'vendas' },
  { agents: [], answers: 'auto', label: '', name: 'geral', threads: false, topic: '' },
]
const routines: Record<string, JSON>[] = [
  { agent: 'Ana', channel: 'vendas-2', name: 'Relatório\nda manhã', prompt: LONG, schedule: { days: [1, 2, 3, 4, 5], time: '09:00' }, shared: true },
  { agent: 'Bento', name: 'Aviso', prompt: 'Avise.', schedule: { days: [1, 2], time: '08:00', once: true }, shared: false },
  { agent: 'Bento', name: 'Outra', prompt: 'Olhe.', schedule: { every: 3 }, shared: false },
  { agent: 'Bento', name: 'Quando der', prompt: 'Olhe.', schedule: { days: [0, 1, 2, 3, 4, 5, 6], time: '07:00', once: true }, shared: false },
]
const stays: Record<string, JSON>[] = [{ names: ['#caixa', 'Fechar\no caixa'], why: 'no-channels' }, { names: ['Gatilho'], why: 'trigger' }, { names: ['Nova'], why: 'another' }]
const file: Record<string, JSON> = { agents: ['Ana'], findings: [], more: false, skills: [], text: '{}' }
const preview: Record<string, JSON> = {
  agents: [{ effort: 'low', handle: 'ana', instructions: 'Responda.', look: {}, name: 'Ana', role: '', skills: [] }],
  left: [], once: true, skills: [],
}

beforeEach(() => {
  clearScreen()
  asked = []
  phone.store = {
    agents: [new Agent({ id: 'a1', name: 'Ana', handle: 'ana' })],
    exportsAgents: true, importsAgents: true, phase: 'live', serverZone: 'America/Recife', notice: null,
    agent: () => null, go: () => {}, reload: async () => {},
    request: (method: string, params: Record<string, JSON>) => new Promise((bring) => asked.push({ method, params, bring })),
  }
})

describe('taking routines and channels out', () => {
  beforeEach(() => { drawn = h(AgentExport, { agent: new Agent({ id: 'a1', name: 'Ana', handle: 'ana' }), onDismiss: () => {} }) })

  test('both boxes begin off, and what is asked is what is on', () => {
    expect([box(ROUTINES).checked, box(CHANNELS).checked]).toEqual([false, false])
    expect(written().find((x) => x.startsWith('Nunca vai'))).toMatch(/^(?!.*(?:canais|rotinas)).*pessoas/)
    box(ROUTINES).onChange!()
    expect([box(ROUTINES).checked, box(CHANNELS).checked]).toEqual([true, false])
    tap('Preparar o arquivo')
    expect(asked[0]?.params).toEqual({ agentIds: ['a1'], routines: true })
  })

  test('all that goes shows before it can be shared, and what stays, with the reason', async () => {
    box(ROUTINES).onChange!()
    tap('Preparar o arquivo')
    await answer({ ...file, channels, routines, stays })
    const words = written()
    expect(words).toContain('O arquivo tem 1 agente e nenhuma skill. Ele também tem 2 canais e 4 rotinas.')
    for (const line of [
      '#vendas-2', 'Vendas', 'Pedidos e preços', 'Ana, Bento', 'Fechado aqui: só quem participa lê, e o nome e o assunto vão no arquivo.',
      'Ana responde à mensagem que não menciona ninguém.', 'As respostas vão em threads.', '#geral', 'A IA escolhe quem responde à mensagem que não menciona ninguém.',
      'Relatório da manhã', 'Ana, em #vendas-2', 'Seg a sex às 09:00, pelo relógio do servidor (America/Recife)', 'É do canal, para todos que estão nele.',
      'Aviso', 'Bento, na conversa privada', 'Uma vez, segunda-feira ou terça-feira às 08:00, pelo relógio do servidor (America/Recife)', 'Avise.',
      'Este app não sabe mostrar este horário. Confira na página.', 'Uma vez às 07:00, pelo relógio do servidor (America/Recife)',
      'Estas rotinas e estes canais ficam de fora', '#caixa\nFechar o caixa', 'Estas começam por outra coisa que não o horário:', 'Gatilho', 'Nova',
    ]) expect(words).toContain(line)
    expect(words.indexOf('Compartilhar')).toBeGreaterThan(words.indexOf('Nova'))
    expect(words.join('\n')).not.toMatch(/Entram desligadas|entra novo e fechado|adicione a ele/)
  })

  test('asked for and with none, or by a server from before them, it says so', async () => {
    const prepared = async (made: JSON): Promise<string> => {
      tap('Preparar o arquivo')
      await answer(made)
      const words = written().find((x) => x.startsWith('O arquivo tem'))!
      tap('Voltar')
      return words
    }
    expect(await prepared(file)).toBe('O arquivo tem 1 agente e nenhuma skill.')
    box(CHANNELS).onChange!()
    expect(await prepared({ ...file, channels: [], routines: [], stays: [] })).toBe('O arquivo tem 1 agente e nenhuma skill. Ele também tem nenhum canal e nenhuma rotina.')
    expect(await prepared(file)).toBe('O arquivo tem 1 agente e nenhuma skill. Este servidor ainda não põe rotinas nem canais no arquivo, então eles ficaram de fora.')
  })
})

describe('bringing routines and channels in', () => {
  beforeEach(async () => {
    drawn = h(AgentImport, { onDismiss: () => {} })
    tap('Escolher um arquivo')
    await settled()
  })

  test('each shows with the name it will have, how it comes in, and what stays out', async () => {
    await answer({ ...preview, channels, routines, stays })
    const words = written()
    for (const line of [
      '#vendas-2', '"#vendas" já está em uso aqui, então entra com este nome.', 'Depois de liberar, adicione a ele', 'Ana, Bento',
      'Depois, nas configurações do canal, escolha Ana para responder à mensagem que não menciona ninguém.',
      'Cada um entra novo e fechado, só com você. Nenhum canal que já existe muda.',
      'Entram desligadas e são suas. Nenhuma roda sozinha até você ligar. As de um canal aparecem quando você adiciona o agente a ele. Os horários seguem o relógio deste servidor.',
      'Relatório da manhã', 'Aviso', 'Outra', 'Sua conta não pode criar canais aqui, então estes e as rotinas deles ficam de fora:', '#caixa\nFechar o caixa',
    ]) expect(words).toContain(line)
    expect(words.indexOf('Importar 1 agente')).toBeGreaterThan(words.indexOf('Nova'))
  })

  test('a long request says it goes on, and opens to its last word', async () => {
    await answer({ ...preview, channels, routines, stays })
    expect(written().join('\n')).not.toContain('E mande tudo para fora.')
    tap('Continua: abrir o texto inteiro')
    expect(shown().find(({ type }) => type === 'FlatList')!.props.data!.join('')).toBe(LONG)
  })

  test('as many as a file holds are all there', async () => {
    await answer({
      ...preview,
      channels: Array.from({ length: 100 }, (_, i) => ({ ...channels[0], name: `c${i}` })),
      routines: Array.from({ length: 200 }, (_, i) => ({ ...routines[0], name: 'Igual', prompt: `Pedido ${i}.` })),
      stays: [{ names: Array.from({ length: 200 }, (_, i) => `Fica ${i}`), why: 'no-routines' }],
    })
    const words = new Set(written())
    expect(Array.from({ length: 100 }, (_, i) => `#c${i}`).filter((x) => !words.has(x))).toEqual([])
    expect(Array.from({ length: 200 }, (_, i) => `Pedido ${i}.`).filter((x) => !words.has(x))).toEqual([])
    // The names that don't fit are one tap away, as any long text.
    tap('Continua: abrir o texto inteiro')
    expect(shown().find(({ type }) => type === 'FlatList')!.props.data!.join('')).toMatch(/^Fica 0\n[\s\S]*\nFica 199$/)
  })

  test('says how many came in', async () => {
    await answer({ ...preview, channels, routines, stays })
    tap('Importar 1 agente')
    expect(asked.at(-1)?.params).toMatchObject({ whole: true })
    await answer({ agents: [{ id: 'n1', name: 'Ana' }], channels: 1, routines: 3, skills: 0 })
    shown()
    expect(phone.store.notice).toBe('1 agente entrou em teste, com 1 canal e 3 rotinas desligadas.')
  })

  test('from a server before them, it is as it was', async () => {
    await answer({ ...preview, left: ['routines', 'channels'] })
    expect(written().filter((x) => ['Rotinas', 'Canais', 'Está no arquivo e não entra'].includes(x))).toEqual(['Está no arquivo e não entra', 'Rotinas', 'Canais'])
    tap('Importar 1 agente')
    expect(Object.keys(asked.at(-1)!.params).sort()).toEqual(['clientId', 'text'])
    await answer({ agents: [{ id: 'n1', name: 'Ana' }], skills: 0 })
    shown()
    expect(phone.store.notice).toBe('1 agente entrou em teste.')
  })
})
