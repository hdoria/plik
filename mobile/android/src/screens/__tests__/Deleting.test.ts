import { createElement as h, type ReactNode } from 'react'
import { beforeEach, expect, test, vi } from 'vitest'
import { Routine } from '../../core/Models'
import { ChannelSettings } from '../Channels'
import { RoutineEditor } from '../RoutineEditor'
import { clearScreen, onScreen } from './onScreen'

const { names, phone } = vi.hoisted(() => ({
  names: (...all: string[]) => Object.fromEntries(all.map((name) => [name, name])),
  phone: { store: {} as Record<string, unknown> },
}))
vi.mock('react', async (original) => ({ ...(await original<object>()), ...(await import('./onScreen')).hooks }))
vi.mock('react-native', () => ({ ...names('Modal', 'Pressable', 'ScrollView', 'Text', 'View'), Platform: { select: () => '' } }))
vi.mock('../../app/Store', () => ({ Refusal: class extends Error {}, useStore: () => phone.store }))
vi.mock('../../ui/L10n', () => ({ L10n: { locale: 'pt-BR' }, t: (text: string, ...args: unknown[]) => args.reduce<string>((said, arg) => said.replace('%@', String(arg)), text) }))
vi.mock('../../ui/Theme', () => ({ alpha: () => '', body: () => ({}), display: () => ({}), useTheme: () => ({}) }))
vi.mock('../../ui/Design', () => ({ Icon: 'Icon', Icons: {} }))
vi.mock('../../ui/Components', () => names('AgentFace'))
vi.mock('../../ui/Scaffolds', () => names('Confirm', 'Sheet'))
vi.mock('../Chat', () => names('Spinner'))
vi.mock('../TeamKit', () => ({
  ...names('FormButton', 'FormColumn', 'FormError', 'FormField', 'FormPicker', 'FormRow', 'FormSection', 'FormSheet', 'FormToggle', 'SegmentedTrack'),
  rememberHaptics: () => ({ selection: () => {}, success: () => {} }),
}))

beforeEach(() => {
  clearScreen()
  phone.store = { team: [], conversations: [], connectors: [], routines: [], conversation: () => null }
})

/** Writes another name in the form and asks to delete it: what is written there, and the question. */
const asking = (screen: ReactNode, button: string, typed: string) => {
  const name = () => onScreen(screen).find((p) => p.type === 'FormField')!.props
  const question = (): unknown => onScreen(screen).find((p) => p.type === 'Confirm')?.props.title
  name().onValueChange(typed)
  expect(question()).toBeUndefined()
  onScreen(screen).find((p) => p.type === 'FormButton' && p.props.title === button)!.props.onClick()
  return { question, written: (): unknown => name().value }
}

test('a channel is asked about by the name it has now, not the one being typed', () => {
  const holds = (name: string) => { phone.store.conversation = () => ({ id: 'c', name, topic: '', members: [], isChannel: true }) }
  holds('sales')
  const { question, written } = asking(h(ChannelSettings, { id: 'c', onDismiss: () => {} }), 'Apagar canal', 'deals')
  expect(question()).toBe('Apagar #sales?')
  // Someone else changes its name.
  holds('selling')
  expect(question()).toBe('Apagar #selling?')
  // Someone else deletes it: the name it opened with.
  phone.store.conversation = () => null
  expect(question()).toBe('Apagar #sales?')
  expect(written()).toBe('deals')
})

test('a routine is asked about by the name it has now, not the one being typed', () => {
  const named = (name: string): Routine => Routine.decode({ id: 'r', name, agentId: 'a', conversationId: 'c' })
  const opened = named('Morning')
  phone.store.routines = [opened]
  const { question, written } = asking(h(RoutineEditor, { existing: opened, onDismiss: () => {} }), 'Apagar rotina', 'Evening')
  expect(question()).toBe('Apagar Morning?')
  phone.store.routines = [named('Daily')]
  expect(question()).toBe('Apagar Daily?')
  phone.store.routines = []
  expect(question()).toBe('Apagar Morning?')
  expect(written()).toBe('Evening')
})
