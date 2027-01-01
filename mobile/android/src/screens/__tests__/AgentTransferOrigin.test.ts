import { createElement as h, type ReactNode } from 'react'
import { beforeEach, describe, expect, test, vi } from 'vitest'
import { AgentImport } from '../AgentTransfer'
import type { JSON } from '../../core/Models'
import { clearScreen, onScreen, spoken, type Piece } from './onScreen'

const phone = vi.hoisted(() => ({ asked: [] as string[], picked: {} as object, store: {} as Record<string, unknown> }))
const named = vi.hoisted(() => (...names: string[]) => Object.fromEntries(names.map((name) => [name, name])))
vi.mock('react', async (original) => ({ ...(await original<object>()), ...(await import('./onScreen')).hooks }))
vi.mock('react-native', () => ({ ...named('FlatList', 'ScrollView', 'Text', 'View'), AccessibilityInfo: {}, Platform: { OS: 'android' }, useWindowDimensions: () => ({ height: 800 }) }))
vi.mock('expo-localization', () => ({ getCalendars: () => [], getLocales: () => [{ languageCode: 'pt', languageTag: 'pt-BR' }] }))
vi.mock('../../app/ExportFile', () => ({ shareExport: () => {}, useShareVisit: () => ({ here: () => true, leave: () => {} }) }))
vi.mock('../../app/Nav', () => ({ Route: {}, useNav: () => ({}), useTabShown: () => true }))
vi.mock('../../app/PickedFile', () => ({ pickedSource: (picked: object) => picked }))
vi.mock('../../app/Store', () => ({ Refusal: class { why = '' }, useStore: () => phone.store, useStoreRef: () => phone.store }))
vi.mock('../../ui/Components', () => named('AgentFace'))
vi.mock('../../ui/Design', () => ({ ...named('BigButton', 'GroupLabel', 'QuietButton', 'SoftButton'), Icons: {}, card: () => ({}) }))
vi.mock('../../ui/Scaffolds', () => named('Sheet', 'WholeTitle'))
vi.mock('../../ui/Theme', () => ({ body: () => ({}), useTheme: () => ({}) }))
vi.mock('../AgentEditor', () => ({ effortName: (x: string) => x }))
vi.mock('../TeamKit', () => ({ ...named('FormColumn', 'FormError', 'FormField', 'FormSection', 'FormSheet', 'FormToggle', 'SmallButton'), rememberHaptics: () => ({ success: () => {} }) }))
vi.mock('../WebView', () => ({ shareFiles: () => {} }))
vi.mock('../YouForms', () => ({
  youPickDocument: async (types: string[]) => {
    phone.asked = types
    return phone.picked
  },
}))

type Shown = Piece & { props: Piece['props'] & { header?: string } }
let preview: Record<string, JSON>
let drawn: ReactNode
const shown = (): Shown[] => onScreen(drawn)
/** All that is written there, the app's words and the file's, in order. */
const written = (): string[] =>
  shown().flatMap(({ type, props }) => [props.header, type === 'Text' ? spoken([{ type, props, within: [] }])[0] : props.text, props.title].filter((x): x is string => typeof x === 'string'))
const pick = async (): Promise<string[]> => {
  shown().find(({ props }) => props.title === 'Escolher um arquivo')!.props.onClick!()
  for (let i = 0; i < 30; i++) await Promise.resolve()
  return written()
}
const FROM = 'Este é um Template do OpenClaw, na versão 1 do formato.'
const SEE = 'Veja abaixo o que dele fica de fora.'
const HEAD = 'Está no pacote do OpenClaw e não entra'

beforeEach(() => {
  clearScreen()
  preview = { agents: [{ effort: 'low', handle: 'faro', instructions: 'Responda.', look: {}, name: 'Faro', role: '', skills: [] }], left: [], once: true, skills: [] }
  phone.picked = { size: 2, bytes: async () => Uint8Array.from([0x1f, 0x8b]) }
  phone.store = { agents: [], importsAgents: true, phase: 'live', agent: () => null, go: () => {}, reload: async () => {}, request: async () => preview }
  drawn = h(AgentImport, { onDismiss: () => {} })
})

describe('the package of an OpenClaw Template', () => {
  test('says what it is before the agent, and all that stays before the button', async () => {
    preview = {
      ...preview,
      from: 'openclaw',
      out: [
        { names: ['statuspage', 'tracker'], what: 'connections' }, { names: ['audit'], what: 'plugins' }, { names: ['Resumo\ndo dia'], what: 'routines' },
        { names: ['@acme/triage'], what: 'skills' }, { names: ['checklist'], what: 'skill-parts' }, { more: 11, names: ['LICENSE'], what: 'files' },
        { names: ['BOOTSTRAP.md'], what: 'first-run' }, { names: ['model'], what: 'settings' }, { names: ['agent.channel'], what: 'unknown' }, { names: ['new thing'], what: 'another' },
      ],
    }
    const words = await pick()
    expect(words.indexOf(FROM)).toBeGreaterThan(-1)
    expect(words[words.indexOf(FROM) + 1]).toBe(SEE)
    expect(words.indexOf(SEE)).toBeLessThan(words.indexOf('Faro'))
    const after = words.slice(words.indexOf(HEAD), words.indexOf('Importar 1 agente'))
    expect(after).toEqual([
      HEAD,
      'Conexões. O agente só usa esses serviços depois que você conectar aqui e liberar para ele.', 'statuspage\ntracker',
      'Plugins. O que eles faziam lá, o agente não faz aqui.', 'audit',
      'O que rodava sozinho. Aqui nada roda até você criar uma rotina para isso.', 'Resumo do dia',
      'Skills que o pacote só cita pelo nome. O agente fica sem elas até alguém adicionar o texto aqui.', '@acme/triage',
      'Arquivos e ajustes destas skills. Só o texto entra, e um passo que precise do resto não funciona.', 'checklist',
      'Arquivos. O agente não os lê aqui.', 'LICENSE', 'E mais 11.',
      'A primeira conversa. O agente não começa perguntando o que está lá.', 'BOOTSTRAP.md',
      'Ajustes. Aqui valem os que você escolher na página do agente.', 'model',
      'Partes que esta versão não conhece. Veja no OpenClaw o que elas fazem antes de liberar o agente.', 'agent.channel',
      'new thing',
    ])
  })

  test('one with nothing that stays sends no one to look for it', async () => {
    preview = { ...preview, from: 'openclaw', out: [] }
    const words = await pick()
    expect(words).toContain(FROM)
    expect(words).not.toContain(SEE)
    expect(words).not.toContain(HEAD)
  })

  test('a file of agents says nothing of it', async () => {
    const words = await pick()
    expect(words).toContain('Importar 1 agente')
    expect(words.join('\n')).not.toMatch(/OpenClaw|não entra/)
  })

  test('the phone offers it to pick, and says when it is too big', async () => {
    phone.picked = { size: 2_000_000, bytes: async () => { const big = new Uint8Array(2_000_000); big.set([0x1f, 0x8b]); return big } }
    const words = await pick()
    expect(words).toContain('Esse pacote passa do tamanho que entra: 1 MB como está e 8 MB aberto. Tire dele as imagens e outros arquivos grandes e gere de novo.')
    expect(phone.asked).toEqual(expect.arrayContaining(['application/json', 'application/gzip', 'application/x-gzip']))
  })
})
