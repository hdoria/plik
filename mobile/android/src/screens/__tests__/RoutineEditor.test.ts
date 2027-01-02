import { createElement as h } from 'react'
import { beforeEach, describe, expect, test, vi } from 'vitest'
import { Refusal } from '../../app/Store'
import { type JSON as Json, Routine } from '../../core/Models'
import { RoutineEditor } from '../RoutineEditor'
import { clearScreen, onScreen, type Piece } from './onScreen'

const { names, phone } = vi.hoisted(() => ({
  names: (...all: string[]) => Object.fromEntries(all.map((name) => [name, name])),
  phone: { store: {} as Record<string, unknown> },
}))
vi.mock('react', async (original) => ({ ...(await original<object>()), ...(await import('./onScreen')).hooks }))
vi.mock('react-native', () => ({ ...names('Modal', 'Pressable', 'ScrollView', 'Text', 'View'), Platform: { select: () => '' }, useWindowDimensions: () => ({ width: 400 }) }))
vi.mock('../../app/Store', () => ({
  Refusal: class extends Error {
    constructor(readonly why: string) { super(why) }
  },
  useStore: () => phone.store,
}))
vi.mock('../../ui/L10n', () => ({ L10n: { locale: 'pt-BR' }, t: (text: string) => text }))
vi.mock('../../ui/Theme', () => ({ alpha: () => '', body: () => ({}), display: () => ({}), useTheme: () => ({}) }))
vi.mock('../../ui/Design', () => ({ Icons: {} }))
vi.mock('../../ui/Scaffolds', () => names('Confirm'))
vi.mock('../TeamKit', () => ({
  ...names('FormButton', 'FormColumn', 'FormError', 'FormField', 'FormPicker', 'FormRow', 'FormSection', 'FormSheet', 'FormToggle', 'SegmentedTrack'),
  rememberHaptics: () => ({ selection: () => {}, success: () => {} }),
}))

const routine = { id: 'r', name: 'Morning', agentId: 'a', conversationId: 'c', prompt: 'Sum up', enabled: true }
const timed = Routine.decode({ ...routine, schedule: { days: [1, 3], time: '09:00' } })
const polled = Routine.decode({ ...routine, trigger: { kind: 'poll', connectorId: 'mail', tool: 'list', args: {}, everyMinutes: 5 } })

let existing: Routine
let asked: string[]
let sent: Record<string, Json>[]
let accept: () => void
let refuse: (why: string) => void
let done: ReturnType<typeof vi.fn<() => void>>

beforeEach(() => {
  clearScreen()
  existing = timed
  asked = []
  sent = []
  done = vi.fn<() => void>()
  const tools = ['list', 'search'].map((name) => ({ name, cls: 'read', enabled: true }))
  phone.store = {
    team: [{ id: 'a', name: 'Ana' }, { id: 'b', name: 'Bia' }],
    conversations: [{ id: 'c', name: 'sales', isChannel: true, members: ['a', 'b'] }],
    connectors: [{ id: 'mail', name: 'Mail', tools }, { id: 'tasks', name: 'Tasks', tools }],
    routines: [],
    conversation: (id: string) => ({ isChannel: id === 'c' }),
    launch: (work: () => Promise<unknown>) => void work(),
    checkTrigger: async () => 'Nothing new',
    removeRoutine: async () => void asked.push('removeRoutine'),
    request: (method: string, { routine: one }: { routine: Record<string, Json> }) => {
      asked.push(method)
      sent.push(one)
      return new Promise((yes, no) => {
        accept = () => yes(one)
        refuse = (why) => no(new Refusal(why))
      })
    },
  }
})

const settled = (): Promise<void> => new Promise((end) => setTimeout(end))
const screen = (): Piece[] => onScreen(h(RoutineEditor, { existing, onDismiss: done }))
const find = (type: string): Piece['props'] | undefined => screen().find((p) => p.type === type)?.props
const save = (): void => find('FormSheet')!.onConfirm()
/** The first with these words that can be tapped. */
const tap = (words: string): void => screen().find((p) => p.type === 'Text' && p.props.children === words && p.within.at(-1)?.type === 'Pressable')!.within.at(-1)!.props.onPress()

/** Everything the person can change or open in the form, whatever it is: all but saving it and leaving it. */
const controls = (pieces: Piece[]): { act: () => void; locked: boolean }[] =>
  pieces.flatMap(({ type, props: p }) => {
    const acts: Record<string, () => void> = {
      FormField: () => p.onValueChange(`${p.value}x`),
      FormToggle: () => p.onChange(!p.checked),
      FormPicker: () => p.onSelect(p.options.find(([id]: [string]) => id !== '' && id !== p.selected)[0]),
      SegmentedTrack: () => p.onSelect(1 - p.selected),
      FormRow: () => p.onClick(),
      FormButton: () => p.onClick(),
      Pressable: () => p.onPress(),
    }
    return type in acts ? [{ act: acts[type]!, locked: p.enabled === false || (p.disabled === true && p.accessibilityState?.disabled === true) }] : []
  })
/** What the form holds, says and has open. */
const holds = (pieces: Piece[]): unknown[] =>
  pieces
    .filter((p) => /^(Form(Field|Toggle|Picker)|SegmentedTrack|Pressable|Text|Confirm|Modal)$/.test(p.type))
    .map(({ type, props: p }) => [type, p.title, p.value, p.checked, p.selected, p.accessibilityState?.checked, typeof p.children === 'string' ? p.children : null])

describe('while a routine is saved', () => {
  test.each([
    ['at set times', timed, 16],
    ['when something new shows up', polled, 12],
  ])('nothing in its form moves, from the tap on, and all of it does again when refused: one that runs %s', async (_, one, count) => {
    existing = one
    const before = screen()
    const held = holds(before)
    expect(controls(before)).toHaveLength(count)
    expect(controls(before).filter((c) => c.locked)).toEqual([])

    save()
    // Before the next drawing, and after it.
    for (const c of controls(before)) c.act()
    const during = screen()
    expect(holds(during)).toEqual(held)
    expect(controls(during)).toHaveLength(count)
    expect(controls(during).filter((c) => !c.locked)).toEqual([])
    for (const c of controls(during)) c.act()
    await settled()
    expect(holds(screen())).toEqual(held)
    expect(asked).toEqual(['saveRoutine'])
    expect(done).not.toHaveBeenCalled()

    refuse('Not now')
    await settled()
    expect(find('FormError')).toEqual({ text: 'Not now' })
    expect(controls(screen()).filter((c) => c.locked)).toEqual([])
    find('FormField')!.onValueChange('Evening')
    expect(find('FormField')!.value).toBe('Evening')
  })

  test('a time still being picked is not taken', async () => {
    const time = (): unknown => screen().find((p) => p.type === 'Text' && p.within.at(-1)?.type === 'FormRow' && p.props.children !== 'Hora')!.props.children
    const was = time()
    find('FormRow')!.onClick()
    tap('07')
    save()
    tap('OK')
    expect(find('Modal')).toBeUndefined()
    refuse('Not now')
    await settled()
    expect(time()).toBe(was)
    find('FormRow')!.onClick()
    tap('07')
    tap('OK')
    expect(time()).toBe('07:00')
  })

  test('the deleting asked for right before is not sent with it', async () => {
    screen().find((p) => p.type === 'FormButton')!.props.onClick()
    save()
    find('Confirm')!.onConfirm()
    await settled()
    expect(asked).toEqual(['saveRoutine'])
  })

  test('what it shows as it closes is what was sent', async () => {
    find('FormField')!.onValueChange('Daily')
    save()
    find('FormField')!.onValueChange('Weekly')
    expect(find('FormField')!.value).toBe('Daily')
    accept()
    await settled()
    expect(sent.map((r) => [r.id, r.name])).toEqual([['r', 'Daily']])
    expect(done).toHaveBeenCalledTimes(1)
  })
})
