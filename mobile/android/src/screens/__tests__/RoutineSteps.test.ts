import { createElement as h } from 'react'
import { beforeEach, describe, expect, test, vi } from 'vitest'
import { Route } from '../../app/Nav'
import { type JSON as Json, Message, Routine } from '../../core/Models'
import type { StepsShelf } from '../../core/RoutineSteps'
import { FinishedWork } from '../Replies'
import { clearScreen, onScreen } from './onScreen'

const { phone } = vi.hoisted(() => ({ phone: { store: {} as Record<string, unknown> } }))
vi.mock('react', async (original) => ({ ...(await original<object>()), ...(await import('./onScreen')).hooks }))
vi.mock('react-native', () => ({ Pressable: 'Pressable', ScrollView: 'ScrollView', Text: 'Text', View: 'View' }))
vi.mock('../../app/Store', () => ({ Refusal: class {}, useLive: () => '', useStore: () => phone.store }))
vi.mock('../../ui/L10n', () => ({ L10n: { isEnglish: false }, t: (x: string, ...args: unknown[]) => args.reduce<string>((out, arg) => out.replace('%@', String(arg)), x) }))
vi.mock('../../ui/Components', () => ({ AgentFace: 'AgentFace' }))
vi.mock('../../ui/Design', () => ({ Field: 'Field', Icon: 'Icon', Icons: {}, PillButton: 'PillButton', WorkingDots: 'WorkingDots' }))
vi.mock('../../ui/Scaffolds', () => ({ Sheet: 'Sheet' }))
vi.mock('../../ui/Theme', () => ({ body: () => ({}), useTheme: () => ({ danger: 'red' }) }))
vi.mock('../../ui/When', () => ({ When: { duration: (ms: number) => `${ms / 1000} s`, time: (ms: number) => `t${ms / 1000}` } }))
vi.mock('../Artifacts', () => ({ ArtifactStrip: 'ArtifactStrip' }))
vi.mock('../TalkText', () => ({ TalkText: 'TalkText' }))

const routine = Routine.decode({ id: 'weekly', agentId: 'cedar', conversationId: 'garden', scope: 'channel' })
const message = Message.decode({ id: 'run', conversationId: 'garden', author: { kind: 'routine', id: 'weekly' }, at: 0 })

let shelves: StepsShelf[]
let went: unknown[]
let answer: () => Promise<Json>
beforeEach(() => {
  clearScreen()
  shelves = []
  went = []
  phone.store = {
    routines: [routine], phase: 'live', isLive: true, inSight: true, servesSteps: true, serves: () => true,
    replyWork: () => [], request: () => answer(), go: (route: unknown) => void went.push(route),
    showsSources: (shelf: StepsShelf) => { shelves.push(shelf); return () => {} },
  }
})

const pieces = () => onScreen(h(FinishedWork, { message, threadRootId: null }))
const texts = (): string[] => pieces().filter((p) => p.type === 'Text').map((p) => [p.props.children].flat().join(''))
const button = () => pieces().find((p) => p.type === 'Pressable')!
const open = async (json: Json): Promise<void> => {
  answer = async () => json
  button().props.onPress!()
  pieces()
  await shelves[0]!.load()
}

describe('the steps of a routine\'s run, in the conversation', () => {
  test('are closed, with the run\'s hour for a screen reader, and nothing is asked', () => {
    expect(texts()).toEqual(['Etapas'])
    expect(button().props).toMatchObject({ accessibilityLabel: 'Etapas da execução das t0', accessibilityState: { expanded: false } })
    expect(shelves).toEqual([])
  })

  test('open to each one with its time, how it went and how long it took', async () => {
    await open({ recorded: true, steps: [{ at: 1000, what: 'start' }, { at: 2000, what: 'work', kinds: ['wiki'], state: 'done' }, { at: 5000, what: 'end', state: 'answered' }] })
    expect(texts()).toEqual(['Etapas', 't1', 'Começou', 't2', 'Wiki', 'Concluída · 3 s', 't5', 'Respondeu'])
    expect(button().props).toMatchObject({ accessibilityState: { expanded: true } })
    button().props.onPress!()
    expect(texts()).toEqual(['Etapas'])
  })

  test('say that a run from before has none written down', async () => {
    await open({ recorded: false, steps: [] })
    expect(texts()).toEqual(['Etapas', 'Sem etapas registradas: esta execução é de antes de elas serem guardadas.'])
  })

  test('lead whoever decides to the request that waits, and nobody else', async () => {
    const buttons = () => pieces().filter((p) => p.type === 'PillButton')
    await open({ steps: [{ at: 1000, what: 'approval', state: 'waiting' }] })
    buttons()[0]!.props.onClick!()
    expect(went).toEqual([Route.Approval('garden', 'run')])
    answer = async () => ({ steps: [{ at: 1000, what: 'approval' }] })
    await shelves[0]!.load()
    expect([buttons(), texts().at(-1)]).toEqual([[], 'Para quem salvou a rotina'])
  })

  test('a refusal says so, lists nothing, and can be tried again', async () => {
    await open({ steps: [{ at: 1000, what: 'start' }] })
    answer = async () => { throw Object.assign(new Error('no'), { offline: false }) }
    await shelves[0]!.load()
    expect(texts()).toEqual(['Etapas', 'Não consegui carregar esta parte.'])
    expect(pieces().filter((p) => p.type === 'PillButton').map((p) => p.props.title)).toEqual(['Tentar de novo'])
  })

  test('aren\'t there on an older server, nor once the routine is gone', () => {
    phone.store.servesSteps = false
    expect(pieces()).toEqual([])
    phone.store = { ...phone.store, servesSteps: true, routines: [] }
    expect(pieces()).toEqual([])
  })
})
