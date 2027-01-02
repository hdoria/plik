import { createElement as h } from 'react'
import { beforeEach, describe, expect, test, vi } from 'vitest'
import { LocalNav, Nav } from '../../app/Nav'
import { Question } from '../../core/Models'
import { AnswerSheet } from '../Asked'
import { clearScreen, onScreen } from './onScreen'

const phone = vi.hoisted(() => ({ store: {} as Record<string, unknown> }))
const named = vi.hoisted(() => (...names: string[]) => Object.fromEntries(names.map((name) => [name, name])))
vi.mock('react', async (original) => ({ ...(await original<object>()), ...(await import('./onScreen')).hooks }))
vi.mock('react-native', () => named('Pressable', 'ScrollView', 'Text', 'View'))
vi.mock('../../app/Store', () => ({ Refusal: class {}, useStore: () => phone.store }))
vi.mock('../../ui/Components', () => named('AgentFace', 'MarkdownView'))
vi.mock('../../ui/Design', () => ({ ...named('BigButton', 'Field', 'Icon', 'SoftButton'), Icons: { AutoMirrored: { Rounded: {} } } }))
vi.mock('../../ui/L10n', () => ({ t: (x: string) => x }))
vi.mock('../../ui/Scaffolds', () => named('Sheet'))
vi.mock('../../ui/Theme', () => ({ body: () => ({}), useTheme: () => ({}) }))
vi.mock('../Chat', () => ({ useHapticFeedback: () => ({ performHapticFeedback: () => {} }) }))

const question = Question.decode({ id: 'q', agentId: 'a', text: 'When?', state: 'open' })
let working: Promise<unknown>[]
beforeEach(() => {
  clearScreen()
  working = []
})

describe.each(['Dispensar', 'Responder'])('a question ended on its sheet with "%s"', (button) => {
  test.each([
    ['closes it', true, 1],
    ['closes nothing when this phone was signed out meanwhile: the sheet open now is of another session', false, 0],
  ])('%s', async (_what, here, closed) => {
    const close = vi.fn()
    phone.store = {
      agent: () => null, conversation: () => null, asked: [question], inboxKnown: true,
      launch: (work: () => Promise<unknown>) => void working.push(work()),
      dismissQuestion: async () => here, answer: async () => here,
    }
    const pieces = onScreen(h(LocalNav.Provider, { value: new Nav() }, h(AnswerSheet, { question, openConversation: () => {}, onDismiss: close })))
    pieces.find((p) => p.props.title === button)!.props.onClick!()
    await Promise.all(working)
    expect(close).toHaveBeenCalledTimes(closed)
  })
})
