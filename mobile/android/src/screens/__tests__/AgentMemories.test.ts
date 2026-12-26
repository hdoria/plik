import { createElement as h } from 'react'
import { afterEach, beforeEach, expect, test, vi } from 'vitest'
import { AGENT_MEMORY_LIMIT, MemoryShelf } from '../../core/AgentMemories'
import type { JSON as Json } from '../../core/Models'
import { AgentMemories } from '../AgentMemories'
import { clearScreen, onScreen, type Piece } from './onScreen'

const { phone, Refusal } = vi.hoisted(() => ({
  phone: { store: {} as Record<string, unknown> },
  Refusal: class extends Error {
    constructor(readonly why: string, readonly offline = false, readonly code: string | null = null) { super(why) }
  },
}))
vi.mock('react', async (original) => ({ ...(await original<object>()), ...(await import('./onScreen')).hooks }))
vi.mock('react-native', () => ({ ActivityIndicator: 'ActivityIndicator', Pressable: 'Pressable', Text: 'Text', View: 'View' }))
vi.mock('../../app/Nav', () => ({ Route: { Chat: (id: string) => id }, useTabShown: () => true }))
vi.mock('../../app/Store', () => ({ Refusal, useStore: () => phone.store }))
vi.mock('../../ui/Design', () => ({ GroupLabel: 'GroupLabel' }))
vi.mock('../../ui/L10n', () => ({ t: (x: string, ...a: string[]) => a.reduce((said, v) => said.replace('%@', v), x) }))
vi.mock('../../ui/Scaffolds', () => ({ Confirm: 'Confirm' }))
vi.mock('../../ui/Theme', () => ({ body: () => ({}), useTheme: () => ({}) }))
vi.mock('../../ui/When', () => ({ When: { ago: () => 'now' } }))
vi.mock('../TeamKit', () => ({
  FormColumn: 'FormColumn', FormError: 'FormError', FormField: 'FormField', FormSection: 'FormSection', FormSheet: 'FormSheet', SmallButton: 'SmallButton',
  rememberHaptics: () => ({ success: () => {} }),
}))

const memory = (id: string, text: string, canEdit: boolean): Json => ({ id, agentId: 'a', conversationId: 'c', text, keptBy: 'me', keptAt: 1, used: true, canEdit })
let asked: [string, Json][]
let working: Promise<void>[]
let shelf: MemoryShelf
/** What someone else made of m3 while this person had it open. */
let theirs: string | null
let by: string
/** Someone else deleted m3. */
let deleted: boolean
/** The list doesn't come. */
let unread: boolean
/** m3 is in use. */
let used: boolean
/** This person sees its agent. */
let seen: boolean
beforeEach(async () => {
  clearScreen()
  asked = []
  working = []
  theirs = null
  by = 'bia'
  deleted = unread = false
  used = seen = true
  phone.store = {
    agent: () => null, conversation: () => null, name: (id: string) => (id === 'me' ? 'Me' : 'Bia'), phase: 'live', serves: () => true,
    launch: (work: () => Promise<void>) => void working.push(work()),
  }
  shelf = new MemoryShelf({
    you: 'me',
    agent: () => (seen ? {} : null),
    conversation: () => ({}),
    request: async (method, params = {}) => {
      const last = { ...memory('m3', theirs ?? 'Closed on Monday', true) as object, used, ...(theirs === null ? {} : { editedBy: by, editedAt: 2 }) }
      if (method === 'agentMemories') {
        if (unread) throw new Refusal('no answer', true)
        return { memories: [memory('m1', 'We open\n at nine', true), memory('m2', 'Not mine', false), ...(deleted ? [] : [last])], more: false }
      }
      asked.push([method, params])
      if (deleted) throw new Refusal('not here', false, 'not-found')
      if (theirs !== null && params.was !== theirs) throw new Refusal('changed', false, 'changed')
      return null
    },
  })
  await shelf.load()
})
const screen = (): Piece[] => onScreen(h(AgentMemories, { shelf, named: true }))
const buttons = (title: string): Piece[] => screen().filter((p) => p.type === 'SmallButton' && p.props.title === title)

test('only what this person may change has its buttons, and each says which one it is for', () => {
  expect(buttons('Editar').map((b) => b.props.label)).toEqual(['Editar. We open at nine', 'Editar. Closed on Monday'])
  expect(buttons('Apagar').map((b) => b.props.label)).toEqual(['Apagar. We open at nine', 'Apagar. Closed on Monday'])
})

test('one is deleted only after the person says yes', async () => {
  buttons('Apagar')[1]!.props.onClick!()
  const [question] = screen().filter((p) => p.type === 'Confirm')
  expect([question!.props.title, asked]).toEqual(['Apagar esta memória?', []])
  question!.props.onDismiss!()
  expect([screen().some((p) => p.type === 'Confirm'), asked]).toEqual([false, []])

  buttons('Apagar')[1]!.props.onClick!()
  screen().find((p) => p.type === 'Confirm')!.props.onConfirm!()
  await Promise.all(working)
  expect(asked).toEqual([['removeAgentMemory', { id: 'm3', was: 'Closed on Monday' }]])
})

test('the editor takes as much as the server does, and changes the one it was opened for', async () => {
  buttons('Editar')[1]!.props.onClick!()
  const field = screen().find((p) => p.type === 'FormField')!.props
  expect([field.value, field.maxLength]).toEqual(['Closed on Monday', AGENT_MEMORY_LIMIT])
  field.onValueChange!(' Closed on Friday ')
  screen().find((p) => p.type === 'FormSheet')!.props.onConfirm!()
  await Promise.all(working)
  expect(asked).toEqual([['editAgentMemory', { id: 'm3', text: 'Closed on Friday', was: 'Closed on Monday' }]])
})

afterEach(() => { vi.useRealTimers() })
const words = (): string => JSON.stringify(screen().map((p) => p.props.text ?? p.props.children ?? null))

test('someone else first: the editor stays with what was typed, says who and what, and saves over that', async () => {
  vi.useFakeTimers()
  buttons('Editar')[1]!.props.onClick!()
  screen().find((p) => p.type === 'FormField')!.props.onValueChange!('Closed on Friday')
  theirs = 'Closed on Sunday'
  screen().find((p) => p.type === 'FormSheet')!.props.onConfirm!()
  await vi.advanceTimersByTimeAsync(MemoryShelf.BEAT)
  await Promise.all(working)
  expect(words()).toContain('Bia mudou esta memória')
  expect(words()).toContain('Closed on Sunday')
  // Heard too, all of it, by whoever doesn't see it come.
  const heard = screen().filter((p) => p.within.some((w) => w.props.accessibilityLiveRegion === 'polite')).map((p) => p.props.text ?? p.props.children)
  expect(heard).toEqual([expect.stringContaining('Bia mudou esta memória'), expect.anything(), 'Closed on Sunday'])
  expect(screen().find((p) => p.type === 'FormField')!.props.value).toBe('Closed on Friday')
  screen().find((p) => p.type === 'FormSheet')!.props.onConfirm!()
  await Promise.all(working)
  expect(asked.map(([, p]) => (p as { was: string }).was)).toEqual(['Closed on Monday', 'Closed on Sunday'])
  expect(screen().some((p) => p.type === 'FormSheet')).toBe(false)
})

test('someone else first: the question comes back with the new words before anything goes', async () => {
  vi.useFakeTimers()
  const question = () => screen().find((p) => p.type === 'Confirm')
  buttons('Apagar')[1]!.props.onClick!()
  theirs = 'Closed on Sunday'
  const { onDismiss, onConfirm } = question()!.props
  onDismiss!()
  onConfirm!()
  expect(question()).toBeUndefined()
  await vi.advanceTimersByTimeAsync(MemoryShelf.BEAT)
  await Promise.all(working)
  expect(question()!.props.message).toContain('Bia mudou esta memória')
  expect(question()!.props.message).toContain('Closed on Sunday')
  question()!.props.onConfirm!()
  await Promise.all(working)
  expect(asked.map(([method, p]) => [method, (p as { was: string }).was])).toEqual([['removeAgentMemory', 'Closed on Monday'], ['removeAgentMemory', 'Closed on Sunday']])
})

test('a change of this same person’s, whose answer was lost, is not said as someone else’s', async () => {
  vi.useFakeTimers()
  by = 'me'
  buttons('Editar')[1]!.props.onClick!()
  screen().find((p) => p.type === 'FormField')!.props.onValueChange!('Closed on Friday')
  theirs = 'Closed on Sunday'
  screen().find((p) => p.type === 'FormSheet')!.props.onConfirm!()
  await vi.advanceTimersByTimeAsync(MemoryShelf.BEAT)
  await Promise.all(working)
  expect(words()).toContain('Uma mudança que você fez antes nesta memória foi salva')
  expect(words()).toContain('Closed on Sunday')
  expect(words()).not.toContain('Me mudou')
  screen().find((p) => p.type === 'FormSheet')!.props.onDismiss!()

  buttons('Apagar')[1]!.props.onClick!()
  const { onDismiss, onConfirm } = screen().find((p) => p.type === 'Confirm')!.props
  theirs = 'Closed on Tuesday'
  onDismiss!()
  onConfirm!()
  await vi.advanceTimersByTimeAsync(MemoryShelf.BEAT)
  await Promise.all(working)
  expect(screen().find((p) => p.type === 'Confirm')!.props.message).toMatch(/^Uma mudança que você fez antes.*Closed on Tuesday/)
})

test('deleted by someone else: the editor stays with what was typed, says so aloud and offers no save', async () => {
  const sheet = () => screen().find((p) => p.type === 'FormSheet')
  const said = () => screen().filter((p) => p.type === 'FormError').map((p) => [p.props.text, p.within.some((w) => w.props.accessibilityLiveRegion === 'polite')])
  buttons('Editar')[1]!.props.onClick!()
  screen().find((p) => p.type === 'FormField')!.props.onValueChange!('Closed on Friday')
  expect([said(), sheet()!.props.confirm]).toEqual([[], 'Salvar'])
  deleted = unread = true
  sheet()!.props.onConfirm!()
  await Promise.all(working)
  expect(said()).toEqual([[expect.stringMatching(/^Esta memória foi apagada/), true]])
  expect([sheet()!.props.confirm, sheet()!.props.busy, screen().find((p) => p.type === 'FormField')!.props.value]).toEqual([null, false, 'Closed on Friday'])
  // Given up: off the list at once, though it couldn't be read again.
  sheet()!.props.onDismiss!()
  expect([sheet(), buttons('Editar').map((b) => b.props.label)]).toEqual([undefined, ['Editar. We open at nine']])
})

test('one out of use says how to use it again, and not once it was deleted', async () => {
  const footer = () => screen().find((p) => p.type === 'FormSection')!.props.footer
  used = false
  await shelf.load()
  buttons('Editar')[1]!.props.onClick!()
  expect(footer()).toMatch(/^Para usar de novo/)
  deleted = true
  await shelf.load()
  expect(footer()).toBeNull()
})

test('whoever sees the agent no more keeps nothing of what was open', async () => {
  buttons('Editar')[1]!.props.onClick!()
  deleted = true
  await shelf.load()
  expect(words()).toContain('Esta memória foi apagada')
  seen = false
  expect(screen().some((p) => p.type === 'FormSheet')).toBe(false)
  expect(words()).not.toContain('Esta memória foi apagada')
})
