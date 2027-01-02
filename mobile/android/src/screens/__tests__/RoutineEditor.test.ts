import { createElement as h } from 'react'
import { beforeEach, describe, expect, test, vi } from 'vitest'
import { FormDrafts } from '../../core/FormDrafts'
import { AiOptions } from '../../core/AiOptions'
import { type JSON as Json, Routine } from '../../core/Models'
import { Refusal } from '../../app/Store'
import { L10n } from '../../ui/L10n'
import { RoutineEditor } from '../RoutineEditor'
import { clearScreen, onScreen, type Piece } from './onScreen'

const { names, phone } = vi.hoisted(() => ({
  names: (...all: string[]) => Object.fromEntries(all.map((name) => [name, name])),
  phone: { store: {} as Record<string, unknown>, uses24hours: undefined as boolean | undefined },
}))
vi.mock('react', async (original) => ({ ...(await original<object>()), ...(await import('./onScreen')).hooks }))
vi.mock('react-native', () => ({ ...names('Modal', 'Pressable', 'ScrollView', 'Text', 'View'), useWindowDimensions: () => ({ width: 400 }) }))
vi.mock('../../app/Store', () => ({
  Refusal: class extends Error {
    constructor(readonly why: string, readonly offline = false) { super(why) }
  },
  useStore: () => phone.store,
}))
vi.mock('expo-localization', () => ({
  getLocales: () => [{ languageCode: 'en', languageTag: 'en-US' }],
  getCalendars: () => [{ uses24hourClock: phone.uses24hours }],
}))
vi.mock('../../ui/Theme', () => ({ alpha: () => '', body: () => ({}), display: () => ({}), useTheme: () => ({}) }))
vi.mock('../../ui/Scaffolds', () => names('Confirm'))
vi.mock('../RoutineSources', () => names('RoutineSources'))
vi.mock('../RoutineWebhook', () => ({ ...names('RoutineWebhook'), useRoutineWebhook: () => null }))
vi.mock('../TeamKit', () => ({
  ...names('FormButton', 'FormColumn', 'FormError', 'FormField', 'FormPicker', 'FormRow', 'FormSection', 'FormSheet', 'FormToggle'),
  rememberHaptics: () => ({ selection: () => {}, success: () => {} }),
}))

const HOUR = 3_600_000
/** The server runs six hours ahead of this phone, and no routine says so yet. */
const ahead = -new Date().getTimezoneOffset() + 6 * 60
let sent: Record<string, Json>[]
let done: ReturnType<typeof vi.fn<() => void>>

beforeEach(() => {
  clearScreen()
  L10n.setLanguage('pt')
  phone.uses24hours = undefined
  sent = []
  done = vi.fn<() => void>()
  const store = {
    team: [{ id: 'a', name: 'Ana' }], conversations: [{ id: 'c', name: 'sales', isChannel: true, members: ['a'] }], routines: [] as Routine[],
    conversation: () => ({ isChannel: true }), agent: () => ({ id: 'a' }), dm: async () => 'dm', serves: () => false,
    launch: (work: () => Promise<unknown>) => void work(),
    routinesNow: async () => store.routines,
    request: async (_: string, { routine }: { routine: Record<string, Json> }) => {
      sent.push(routine)
      const [hour, minute] = (routine.schedule as { time: string }).time.split(':').map(Number)
      const saved = { ...routine, id: routine.id ?? 'new', nextAt: 100 * 24 * HOUR + (hour! * 60 + minute! - ahead) * 60_000 }
      // The news of it comes before its answer.
      store.routines = [Routine.decode(saved)]
      return saved
    },
  }
  phone.store = store
})

const draw = () => onScreen(h(RoutineEditor, { existing: null, onDismiss: done }))
const settled = (): Promise<void> => new Promise((end) => setTimeout(end))
const type = (n: number, text: string): void => (draw().filter((p) => p.type === 'FormField')[n]!.props as unknown as { onValueChange: (x: string) => void }).onValueChange(text)

test("a first routine is put right on the server's clock, even when its news comes before its answer", async () => {
  draw()
  type(0, 'Morning')
  type(1, 'Sum up')
  const save = draw().find((p) => p.type === 'FormSheet')!.props as unknown as { confirmEnabled: boolean; onConfirm: () => void }
  expect(save.confirmEnabled).toBe(true)
  save.onConfirm()
  save.onConfirm()
  await settled()
  expect(sent.map((r) => [r.id, r.conversationId, (r.schedule as { time: string }).time])).toEqual([[undefined, 'dm', '09:00'], ['new', 'dm', '15:00']])
  expect(done).toHaveBeenCalledTimes(1)
})

test('a legacy server requires a warning and explicit confirmation before a second creation', async () => {
  const store = phone.store as { request: (method: string, params: { routine: Record<string, Json>; clientId?: string }) => Promise<unknown> }
  const { request } = store
  const ids: unknown[] = []
  store.request = async (method, params) => {
    const answer = await request(method, params)
    ids.push(params.clientId)
    if (ids.length === 1) throw new Refusal('No connection', true)
    return answer
  }
  const press = async (): Promise<void> => {
    ;(draw().find((p) => p.type === 'FormSheet')!.props as unknown as { onConfirm: () => void }).onConfirm()
    await settled()
  }
  draw()
  type(0, 'Morning')
  type(1, 'Sum up')
  await press()
  expect(done).not.toHaveBeenCalled()
  expect(draw().find((p) => p.type === 'FormError')!.props.text).toContain('Não consegui confirmar')
  await press()
  expect(ids).toHaveLength(1)
  draw().find(p => p.props.title === 'Criar outra rotina')!.props.onClick!()
  const warning = draw().find(p => p.type === 'Confirm')!
  expect(warning.props.message).toContain('duas cópias')
  expect(ids).toHaveLength(1)
  warning.props.onConfirm!()
  await settled()
  expect(ids[1]).not.toBe(ids[0])
  expect(sent[1]?.schedule).toMatchObject({ time: '15:00' })
  expect(done).toHaveBeenCalledTimes(1)
})

test('the question before deleting one has the name it has now, not the one being typed', () => {
  const named = (name: string): Routine => Routine.decode({ id: 'r', name, agentId: 'a', conversationId: 'c' })
  const opened = named('Morning')
  phone.store.routines = [opened]
  const screen = () => onScreen(h(RoutineEditor, { existing: opened, onDismiss: done }))
  const asked = (): unknown => screen().find((p) => p.type === 'Confirm')?.props.title
  const name = () => screen().find((p) => p.type === 'FormField')!.props
  name().onValueChange!('Evening')
  expect(asked()).toBeUndefined()
  screen().find((p) => p.type === 'FormButton' && p.props.title === 'Apagar rotina')!.props.onClick!()
  expect(asked()).toBe('Apagar Morning?')
  // Someone else changes its name.
  phone.store.routines = [named('Daily')]
  expect(asked()).toBe('Apagar Daily?')
  // Someone else deletes it: the name it opened with.
  phone.store.routines = []
  expect(asked()).toBe('Apagar Morning?')
  expect(name().value).toBe('Evening')
})

test('one is asked for at set times, with nothing else to choose from, and so is one that has them', () => {
  for (const existing of [null, Routine.decode({ id: 'r', name: 'Morning', agentId: 'a', schedule: { days: [1], time: '09:00' } })]) {
    clearScreen()
    const drawn = onScreen(h(RoutineEditor, { existing, onDismiss: done }))
    expect(drawn.filter((p) => p.type === 'Pressable')).toHaveLength(7)
    expect(drawn.filter((p) => p.type === 'FormPicker').map((p) => p.props.title)).toEqual(['Quem faz', 'Onde posta'])
  }
})

test.each([
  ['waits for something new', { kind: 'poll', connectorId: 'gh', tool: 'issues', args: { state: 'open' }, everyMinutes: 15, seen: ['1'] }],
  ['is called by a service', { kind: 'webhook', token: 'k' }],
  ['waits for a quiet conversation', { kind: 'quiet', minutes: 30 }],
])('one that %s opens without the times, and changing it keeps what starts it', async (_, trigger) => {
  const existing = Routine.decode({ id: 'r', name: 'Issues', agentId: 'a', conversationId: 'c', prompt: 'Sum up', enabled: true, schedule: { days: [], time: '' }, trigger })
  const screen = () => onScreen(h(RoutineEditor, { existing, onDismiss: done }))
  screen()
  const drawn = screen()
  expect(drawn.some((p) => p.type === 'Text' && String(p.props.children).startsWith('Este agendamento avançado será mantido.'))).toBe(true)
  expect(drawn.filter((p) => p.type === 'Pressable')).toEqual([])
  type(0, 'New issues')
  const save = screen().find((p) => p.type === 'FormSheet')!.props as unknown as { confirmEnabled: boolean; onConfirm: () => void }
  expect(save.confirmEnabled).toBe(true)
  save.onConfirm()
  await settled()
  expect(sent).toEqual([{ id: 'r', name: 'New issues', agentId: 'a', conversationId: 'c', prompt: 'Sum up', enabled: true, schedule: { days: [], time: '' }, trigger, wasEnabled: true, wasSchedule: { days: [], time: '' } }])
  expect(done).toHaveBeenCalledTimes(1)
})

test('one that ran with its form open is renamed as it came: on as it showed, and by the times it had', async () => {
  // It runs only once, at nine on the server, and nothing told the server's clock as it opened.
  const schedule = { days: [3, 1], time: '09:00', once: true }
  const existing = Routine.decode({ id: 'r', name: 'Morning', agentId: 'a', conversationId: 'c', prompt: 'Sum up', enabled: true, schedule })
  onScreen(h(RoutineEditor, { existing, onDismiss: done }))
  phone.store.routines = [Routine.decode({ id: 'x', enabled: true, schedule: { days: [1], time: '09:00' }, nextAt: 100 * 24 * HOUR + (9 * 60 - ahead) * 60_000 })]
  const screen = () => onScreen(h(RoutineEditor, { existing, onDismiss: done }))
  ;(screen().filter((p) => p.type === 'FormField')[0]!.props as unknown as { onValueChange: (x: string) => void }).onValueChange('Daily')
  ;(screen().find((p) => p.type === 'FormSheet')!.props as unknown as { onConfirm: () => void }).onConfirm()
  await settled()
  expect(sent).toStrictEqual([{ id: 'r', name: 'Daily', agentId: 'a', conversationId: 'c', prompt: 'Sum up', enabled: true, schedule, wasEnabled: true, wasSchedule: schedule }])
  expect(done).toHaveBeenCalledTimes(1)
})

test('one with an advanced schedule says its next run only while it is on, saved and in the form', () => {
  const at = Date.UTC(2027, 0, 5, 12)
  const monthly = (enabled: boolean): Routine => Routine.decode({ id: 'r', name: 'Close', agentId: 'a', conversationId: 'c', prompt: 'Sum up', enabled, schedule: { days: [], time: '12:00', monthDay: 5 }, nextAt: at })
  const opened = (existing: Routine) => {
    clearScreen()
    const screen = () => onScreen(h(RoutineEditor, { existing, onDismiss: done }))
    screen()
    return {
      says: () => screen().some((p) => p.type === 'Text' && p.props.children === new Date(at).toLocaleString('pt-BR', { dateStyle: 'short', timeStyle: 'short' })),
      turn: (on: boolean): void => (screen().find((p) => p.type === 'FormToggle' && p.props.title === 'Ligada')!.props as unknown as { onChange: (on: boolean) => void }).onChange(on),
    }
  }
  const on = opened(monthly(true))
  expect(on.says()).toBe(true)
  on.turn(false)
  expect(on.says()).toBe(false)
  on.turn(true)
  expect(on.says()).toBe(true)
  // Turned on in the form, it has no next run until it is saved.
  const off = opened(monthly(false))
  expect(off.says()).toBe(false)
  off.turn(true)
  expect(off.says()).toBe(false)
})

test.each([
  ['pt', false, '2:15 PM'],
  ['en', true, '14:15'],
] as const)('the %s editor uses a 24-hour clock of %s in its previews and picker', (language, uses24hours, time) => {
  L10n.setLanguage(language)
  phone.uses24hours = uses24hours
  const base = { id: 'r', name: 'Check orders', agentId: 'a', conversationId: 'c', enabled: true }
  const at = new Date(2027, 0, 10, 14, 15).getTime()
  const words = (pieces: ReturnType<typeof onScreen>): string[] =>
    pieces.filter((p) => p.type === 'Text').map((p) => String(p.props.children).replace(/\s+/g, ' '))
  const advanced = Routine.decode({ ...base, schedule: { days: [], time: '14:15', monthDay: 10 }, nextAt: at })
  expect(words(onScreen(h(RoutineEditor, { existing: advanced, onDismiss: done })))).toEqual(expect.arrayContaining([expect.stringContaining(time)]))
  clearScreen()
  const simple = Routine.decode({ ...base, schedule: { days: [0, 1, 2, 3, 4, 5, 6], time: '14:15' }, nextAt: at })
  const screen = () => onScreen(h(RoutineEditor, { existing: simple, onDismiss: done }))
  expect(words(screen()).filter((word) => word.includes(time)).length).toBeGreaterThan(1)
  screen().find((p) => p.type === 'FormRow')!.props.onClick!()
  const picker = screen()
  expect(words(picker).some((word) => word === time || word === `0${time}`)).toBe(true)
  const wheels = picker.filter((p) => p.type === 'Pressable' && (p.props as { accessibilityRole?: string }).accessibilityRole === 'adjustable')
  expect(wheels).toHaveLength(uses24hours ? 84 : 74)
})

test('what it can look up goes by the agent and the place picked', () => {
  const existing = Routine.decode({ id: 'r', name: 'Morning', agentId: 'a', conversationId: 'c', prompt: 'Sum up' })
  phone.store.team = [{ id: 'a', name: 'Ana' }, { id: 'b', name: 'Bia' }]
  phone.store.conversation = (id: string) => ({ isChannel: id === 'c' })
  const screen = () => onScreen(h(RoutineEditor, { existing, onDismiss: done }))
  const choice = (): unknown => (screen().find((p) => p.type === 'RoutineSources')!.props as unknown as { choice: unknown }).choice
  const pick = (title: string, id: string): void => (screen().find((p) => p.type === 'FormPicker' && p.props.title === title)!.props as unknown as { onSelect: (id: string) => void }).onSelect(id)
  expect(choice()).toEqual({ agentId: 'a', conversationId: 'c' })
  pick('Onde posta', 'dm')
  expect(choice()).toEqual({ agentId: 'a', conversationId: null })
  pick('Onde posta', 'c')
  expect(choice()).toEqual({ agentId: 'a', conversationId: 'c' })
  // The other agent isn't in that channel: the place goes with it.
  pick('Quem faz', 'b')
  expect(choice()).toEqual({ agentId: 'b', conversationId: null })
})

describe('while it is saved', () => {
  interface Shown { title?: string; value?: string; checked?: boolean; selected?: string; options?: [string, string][]; enabled?: boolean; disabled?: boolean; held?: boolean; accessibilityState?: { checked?: boolean; disabled?: boolean } }
  interface Taken { onValueChange: (text: string) => void; onChange: (on: boolean) => void; onSelect: (id: string) => void; onClick: () => void; onPress: () => void }
  interface Control { act: () => void; locked: boolean }
  /** Everything the person can change or open in the form, whatever it is: all but saving it and leaving it. */
  const controls = (all: Piece[]): Control[] =>
    all.flatMap(({ type: kind, props }): Control[] => {
      const p = props as unknown as Shown & Taken
      const acts: Record<string, () => void> = {
        FormField: () => p.onValueChange(`${p.value}x`),
        FormToggle: () => p.onChange(!p.checked),
        FormPicker: () => p.onSelect(p.options!.find(([id]) => id !== p.selected)![0]),
        FormRow: () => p.onClick(),
        FormButton: () => p.onClick(),
        Pressable: () => p.onPress(),
      }
      const locked = p.enabled === false || (p.disabled === true && p.accessibilityState?.disabled === true)
      return kind in acts ? [{ act: acts[kind]!, locked }] : []
    })
  /** What the form holds, says and has open. */
  const holds = (all: Piece[]): unknown[] =>
    all.filter((p) => /^(Form(Field|Toggle|Picker)|Pressable|Text|Confirm|Modal)$/.test(p.type)).map(({ type: kind, props }) => {
      const p = props as unknown as Shown
      return [kind, p.title, p.value, p.checked, p.selected, p.accessibilityState?.checked, typeof props.children === 'string' ? props.children : null]
    })
  const weekly = Routine.decode({ id: 'r', name: 'Morning', agentId: 'a', conversationId: 'c', prompt: 'Sum up', enabled: true, schedule: { days: [1, 3], time: '09:00' } })
  let existing: Routine | null
  const screen = (): Piece[] => onScreen(h(RoutineEditor, { existing, onDismiss: done }))
  const find = (kind: string): (Shown & Taken & { onConfirm: () => void; onDismiss: () => void }) | undefined => screen().find((p) => p.type === kind)?.props as never
  const save = (): void => find('FormSheet')!.onConfirm()
  /** The first with these words that can be tapped. */
  const tap = (words: string): void => screen().find((p) => p.type === 'Text' && p.props.children === words && p.within.at(-1)?.type === 'Pressable')!.within.at(-1)!.props.onPress!()
  let asked: string[]
  let refuse: (why: string) => void
  let accept: () => void
  beforeEach(() => {
    existing = weekly
    asked = []
    phone.store.team = [{ id: 'a', name: 'Ana' }, { id: 'b', name: 'Bia' }]
    phone.store.conversations = [{ id: 'c', name: 'sales', isChannel: true, members: ['a', 'b'] }]
    phone.store.conversation = (id: string) => ({ isChannel: id === 'c' })
    phone.store.removeRoutine = async () => void asked.push('removeRoutine')
    phone.store.request = (method: string, { routine }: { routine: Record<string, Json> }) => {
      asked.push(method)
      sent.push(routine)
      return new Promise((yes, no) => {
        accept = () => yes({ ...routine, id: 'r' })
        refuse = (why) => no(new Refusal(why))
      })
    }
  })

  test.each([
    ['one being made', null, 14],
    ['one being changed', weekly, 15],
  ])('nothing in the form moves, from the tap on, and all of it does again when refused: %s', async (_, one, count) => {
    existing = one
    screen()
    if (one === null) {
      type(0, 'Morning')
      type(1, 'Sum up')
    }
    const before = screen()
    const held = holds(before)
    expect(controls(before).filter((c) => c.locked)).toEqual([])

    save()
    // Before the next drawing, and after it.
    for (const c of controls(before)) c.act()
    const during = screen()
    expect(holds(during)).toEqual(held)
    expect(controls(during)).toHaveLength(count)
    expect(controls(during).filter((c) => !c.locked)).toEqual([])
    for (const c of controls(during)) c.act()
    expect(holds(screen())).toEqual(held)
    await settled()
    expect(asked).toEqual(['saveRoutine'])
    expect(done).not.toHaveBeenCalled()

    refuse('Not now')
    await settled()
    expect(find('FormError')).toEqual({ text: 'Not now' })
    expect(holds(screen())).toEqual(held)
    expect(controls(screen()).filter((c) => c.locked)).toEqual([])
    for (let i = 0; i < count; i++) {
      const now = screen()
      controls(now)[i]!.act()
      expect(holds(screen())).not.toEqual(holds(now))
      // What it opened is over the form: closed, for the next one.
      find('Confirm')?.onDismiss()
      if (find('Modal')) tap('Cancelar')
    }
  })

  test('its model does not move either, and does again when refused', async () => {
    const account = { id: 'plan', name: 'Team plan', provider: 'openai', answers: 'everyone', mine: false, state: 'ready' }
    Object.assign(phone.store, {
      managesAgents: true, serves: (method: string) => method === 'aiOptions',
      aiOptions: async () => AiOptions.decode({ providers: [], accounts: [account], default: null, routines: true }),
      agent: () => ({ id: 'a', name: 'Ana', raw: { ai: { provider: 'openai', model: 'gpt-6-luna', account: 'plan' } } }),
    })
    screen()
    await settled()
    const model = () => screen().find((p) => p.type === 'FormPicker' && p.props.title === 'Modelo')!.props as unknown as Shown & Taken
    const before = model()
    expect([before.selected, before.enabled]).toEqual(['', true])
    save()
    before.onSelect('gpt-6.1-terra')
    expect([model().selected, model().enabled]).toEqual(['', false])
    refuse('Not now')
    await settled()
    model().onSelect('gpt-6.1-terra')
    expect([model().selected, model().enabled]).toEqual(['gpt-6.1-terra', true])
    save()
    expect(sent.map((r) => r.model)).toEqual([undefined, 'gpt-6.1-terra'])
  })

  test('a time still being picked is not taken', async () => {
    find('FormRow')!.onClick()
    tap('07')
    save()
    tap('OK')
    expect(find('Modal')).toBeUndefined()
    refuse('Not now')
    await settled()
    const time = (): unknown => screen().find((p) => p.type === 'Text' && p.within.at(-1)?.type === 'FormRow' && p.props.children !== 'Hora')!.props.children
    expect(time()).toBe('09:00')
    find('FormRow')!.onClick()
    tap('07')
    tap('OK')
    expect(time()).toBe('07:00')
  })

  test('the deleting asked for right before is not sent with it', async () => {
    find('FormButton')!.onClick()
    save()
    find('Confirm')!.onConfirm()
    await settled()
    expect(asked).toEqual(['saveRoutine'])
  })

  test('its webhook is held too', async () => {
    screen()
    const held = (): boolean | undefined => find('RoutineWebhook')!.held
    expect(held()).toBe(false)
    save()
    expect(held()).toBe(true)
    refuse('Not now')
    await settled()
    expect(held()).toBe(false)
  })

  test('saved, it closes, and what it showed is what was sent', async () => {
    screen()
    type(0, 'Daily')
    save()
    type(0, 'Weekly')
    expect(find('FormField')!.value).toBe('Daily')
    accept()
    await settled()
    expect(sent.map((r) => [r.id, r.name])).toEqual([['r', 'Daily']])
    expect(done).toHaveBeenCalledTimes(1)
  })
})

test('one saved but for its time takes more changes, and saved again is that same one', async () => {
  const { request } = phone.store as { request: (method: string, params: { routine: Record<string, Json> }) => Promise<unknown> }
  phone.store.request = async (method: string, params: { routine: Record<string, Json> }) => {
    const answer = await request(method, params)
    if (sent.length === 2) throw new Refusal('Not now')
    return answer
  }
  const press = async (): Promise<void> => {
    ;(draw().find((p) => p.type === 'FormSheet')!.props as unknown as { onConfirm: () => void }).onConfirm()
    await settled()
  }
  draw()
  type(0, 'Morning')
  type(1, 'Sum up')
  await press()
  expect(draw().find((p) => p.type === 'FormError')!.props).toEqual({ text: 'Rotina salva. Falta ajustar o horário. Salve de novo para concluir.' })
  expect(done).not.toHaveBeenCalled()
  type(0, 'Daily')
  await press()
  expect(sent.map((r) => [r.id, r.name])).toEqual([[undefined, 'Morning'], ['new', 'Morning'], ['new', 'Daily']])
  expect(done).toHaveBeenCalledTimes(1)
})


test('recovers an edited routine, warns about external changes and sends only on a new click', async () => {
  let receipt: string | null = null
  phone.store.formDrafts = new FormDrafts({
    serves: () => true,
    request: async method => method === 'beginFormSave' ? `form1:${Date.now()}:${crypto.randomUUID()}` : receipt,
  })
  const asked: Record<string, Json>[] = []
  phone.store.request = async (_: string, params: Record<string, Json>) => {
    asked.push(params)
    if (asked.length === 1) throw new Refusal('Offline', true)
    return { id: 'mine' }
  }
  const press = async () => {
    draw().find(p => p.type === 'FormSheet')!.props.onConfirm!()
    await settled()
  }
  /** What only a routine the server has can show. */
  const parts = () => draw().filter(p => /^Routine(Sources|Webhook)$/.test(p.type)).map(p => p.type)
  draw()
  type(0, 'Digest')
  type(1, 'Original')
  await press()
  expect(draw().some(p => p.props.title === 'Tentar novamente')).toBe(true)
  expect(parts()).toEqual([])
  type(1, 'Latest')
  receipt = 'mine'
  phone.store.routines = [Routine.decode({ id: receipt, name: 'Updated', prompt: 'Original', agentId: 'a',
    conversationId: 'c', model: 'new-model', schedule: { time: '17:00', days: [2] }, enabled: false })]
  await press()
  expect(draw().find(p => p.type === 'FormError')!.props.text).toContain('mudou no servidor')
  expect(draw().filter(p => p.type === 'FormField').map(p => p.props.value)).toEqual(['Updated', 'Latest'])
  expect(parts()).toEqual(['RoutineSources', 'RoutineWebhook'])
  expect(asked).toHaveLength(1)
  await press()
  expect(asked[1]).toMatchObject({ routine: { id: 'mine', prompt: 'Latest', conversationId: 'c', schedule: { time: '17:00', days: [2] } } })
  expect(asked[1]).not.toHaveProperty('clientId')
  expect(asked[1]?.routine).not.toHaveProperty('model')
  expect(done).toHaveBeenCalledTimes(1)
})
