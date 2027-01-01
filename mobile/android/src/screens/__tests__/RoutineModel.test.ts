import { createElement as h } from 'react'
import { beforeEach, expect, test, vi } from 'vitest'
import { AiOptions } from '../../core/AiOptions'
import { type JSON as Json, Message } from '../../core/Models'
import { L10n } from '../../ui/L10n'
import { RanWith, RoutineModel } from '../RoutineModel'
import { clearScreen, onScreen } from './onScreen'

const { names, phone } = vi.hoisted(() => ({
  names: (...all: string[]) => Object.fromEntries(all.map((name) => [name, name])),
  phone: { store: {} as Record<string, unknown> },
}))
vi.mock('react', async (original) => ({ ...(await original<object>()), ...(await import('./onScreen')).hooks }))
vi.mock('react-native', () => names('Text', 'View'))
vi.mock('../../app/Store', () => ({ useStore: () => phone.store }))
vi.mock('expo-localization', () => ({ getLocales: () => [{ languageCode: 'pt', languageTag: 'pt-BR' }], getCalendars: () => [{}] }))
vi.mock('../../ui/Theme', () => ({ body: () => ({}), useTheme: () => ({ warn: 'warn' }) }))
vi.mock('../TeamKit', () => names('FormPicker', 'FormSection'))

const account = { id: 'plan', name: 'Team plan', provider: 'openai', answers: 'everyone', mine: false, state: 'ready' }
let read: () => Promise<AiOptions>
let picked: (string | null)[]
beforeEach(() => {
  clearScreen()
  L10n.setLanguage('pt')
  picked = []
  read = async () => AiOptions.decode({ providers: [], accounts: [account], default: null, routines: true })
  phone.store = {
    managesAgents: true, aiRevision: 0, phase: 'live', serves: () => true, aiOptions: () => read(),
    agent: () => ({ name: 'Ana', raw: { ai: { provider: 'openai', model: 'gpt-6-luna', account: 'plan' } } }),
  }
})

const draw = (model: string | null) => onScreen(h(RoutineModel, { agentId: 'a', model, enabled: true, onSelect: (m: string | null) => void picked.push(m) }))
const settled = (): Promise<void> => new Promise((end) => setTimeout(end))
/** Once it was read. */
const shown = async (model: string | null) => {
  draw(model)
  await settled()
  const drawn = draw(model)
  const props = (type: string) => drawn.find((p) => p.type === type)?.props as Record<string, unknown> | undefined
  return { drawn, picker: props('FormPicker') as { selected: string; options: [string, string][]; onSelect: (id: string) => void } | undefined, footer: props('FormSection')?.footer, color: props('FormSection')?.footerColor }
}

test("the model starts as the agent's, another one of the same account can be picked, and the agent's again", async () => {
  const { picker, footer } = await shown(null)
  expect(picker?.selected).toBe('')
  expect(picker?.options.slice(0, 2)).toEqual([['', 'Herdar do agente (GPT-6 Luna)'], ['gpt-6.2-sol', 'GPT-6.2 Sol']])
  expect(footer).toBeNull()
  picker?.onSelect('gpt-6.1-terra')
  picker?.onSelect('')
  expect(picked).toEqual(['gpt-6.1-terra', null])
})

test('it says what picking one means, and warns of one that is gone', async () => {
  const own = await shown('gpt-6.1-terra')
  expect([own.footer, own.color]).toEqual(['Usa a mesma conta ou chave do agente. Se este modelo não puder responder, nenhum outro entra no lugar.', undefined])
  clearScreen()
  const gone = await shown('claude-opus-5-6')
  expect(gone.picker?.options[1]).toEqual(['claude-opus-5-6', 'Claude Opus 5.6 · indisponível'])
  expect([gone.footer, gone.color]).toEqual(['Ana não pode usar Claude Opus 5.6 agora, então esta rotina não roda. Escolha outro modelo ou volte ao do agente.', 'warn'])
})

test('without the list, it says that the routine keeps what it has', async () => {
  read = async () => { throw new Error('No') }
  const { drawn, picker } = await shown('gpt-6.1-terra')
  expect(picker).toBeUndefined()
  expect(JSON.stringify(drawn.map((p) => p.props))).toContain('Não consegui carregar os modelos. A rotina continua com o que tem.')
})

test("who doesn't manage agents asks for no list, and may go back to the agent's", async () => {
  read = async () => { throw new Error('Never asked') }
  phone.store.managesAgents = false
  expect((await shown(null)).picker).toBeUndefined()
  clearScreen()
  const { picker, footer } = await shown('gpt-6.1-terra')
  expect(picker?.options).toEqual([['', 'Herdar do agente'], ['gpt-6.1-terra', 'GPT-6.1 Terra']])
  expect(footer).toBe('Só quem gerencia agentes pode escolher um modelo. Volte ao do agente para esta rotina rodar.')
})

test.each<[Json, string[]]>([
  [{ models: ['gpt-6.1-terra', 'gpt-of-tomorrow'] }, ['Modelo usado: GPT-6.1 Terra, gpt-of-tomorrow']],
  [{ models: ['claude-sonnet-5-6', 'anthropic/claude-sonnet-5.6'] }, ['Modelo usado: Claude Sonnet 5.6']],
  [{ models: [] }, ['Nenhum modelo foi usado.']],
  [{ models: [], unknown: true }, ['Não há registro do modelo que esta execução usou.']],
  [null, []],
])("under a routine's request, what its run used: %j", (ranWith, words) => {
  const message = Message.decode({ id: 'm', author: { kind: 'routine', id: 'daily' }, text: 'Any news?', ranWith })
  expect(onScreen(h(RanWith, { message })).filter((p) => p.type === 'Text').map((p) => p.props.children)).toEqual(words)
})
