import { describe, expect, test } from 'vitest'
import { type JSON as Json, Routine } from '../Models'
import { RoutineForm, type RoutineFields, newRoutine, turned } from '../RoutineForm'

const PHONE = -180 // three hours behind UTC
const NOON = 12 * 3_600_000 // 12:00 UTC, 9:00 on the phone

const routine = (more: Record<string, Json> = {}): Routine =>
  Routine.decode({ id: 'r', name: 'Morning', agentId: 'a', conversationId: 'c', prompt: 'Sum up', enabled: true, schedule: { days: [1, 2], time: '12:00' }, nextAt: NOON, ...more })
const fields = (more: Partial<RoutineFields> = {}): RoutineFields => ({ ...newRoutine, name: ' Morning ', agentId: 'a', prompt: 'Sum up', ...more })
const form = (existing: Routine | null = null): RoutineForm => new RoutineForm(existing, PHONE)
const isChannel = (id: string): boolean => id === 'c'

describe('what a routine sends up', () => {
  test('new, it goes with no id, and its name without the spaces around it', () => {
    expect(form().params(fields(), 'dm-a', form().clock([]))).toEqual({
      routine: { name: 'Morning', agentId: 'a', conversationId: 'dm-a', prompt: 'Sum up', enabled: true, schedule: { days: [1, 2, 3, 4, 5], time: '09:00' } },
    })
    expect(form().params(fields({ once: true, enabled: false }), 'dm-a', form().clock([])).routine).toMatchObject({ enabled: false, schedule: { once: true } })
  })

  test("the time goes on the server's clock, which any routine on it tells, and its days with it", () => {
    const onUtc = [routine({ id: 'off', enabled: false, nextAt: 0 }), routine({ id: 'poll', trigger: { kind: 'poll' }, nextAt: 1 }), routine({ id: 'x' })]
    expect(form().params(fields(), 'c', form().clock(onUtc)).routine.schedule).toEqual({ days: [1, 2, 3, 4, 5], time: '12:00' })
    expect(form().params(fields({ time: 22 * 60, days: new Set([6, 1]) }), 'c', form().clock(onUtc)).routine.schedule).toEqual({ days: [0, 2], time: '01:00' })
  })

  test('changed, it goes with its id', () => {
    const form1 = form(routine())
    const f = form1.opened('z', isChannel, [])
    expect(form1.params({ ...f, prompt: 'New' }, 'c', form1.clock([]))).toEqual({
      routine: { id: 'r', name: 'Morning', agentId: 'a', conversationId: 'c', prompt: 'New', enabled: true, schedule: { days: [1, 2], time: '12:00' } },
    })
  })

  test("saved on a clock that wasn't the one taken for the server's, it goes once more under the id it got", () => {
    const f = fields()
    const answer = { id: 'new', schedule: { days: [1], time: '09:00' }, nextAt: 9 * 3_600_000 } // the server is on UTC
    const moved = form().moved(answer, form().clock([]))
    expect(moved).toEqual({ savedId: 'new', offset: 0 })
    expect(form().params(f, 'c', moved!).routine).toMatchObject({ id: 'new', schedule: { time: '12:00' } })
    // The second time it is where it was picked.
    expect(form().moved({ id: 'new', schedule: { time: '12:00' }, nextAt: NOON }, moved!)).toBeNull()
  })

  test.each<[string, Json | null]>([
    ["the server is on the phone's clock", { id: 'n', schedule: { time: '09:00' }, nextAt: NOON }],
    ['it is off, with no next run', { id: 'n', schedule: { time: '09:00' }, nextAt: null }],
    ['the answer says nothing', null],
  ])('it goes once when %s', (_, answer) => {
    expect(form().moved(answer, form().clock([]))).toBeNull()
  })

  test.each<[string, Record<string, Json>]>([
    ['on a date', { schedule: { days: [], time: '08:00', date: '2027-01-05' } }],
    ['monthly', { schedule: { days: [], time: '08:00', monthDay: 5 } }],
    ['several times a day', { schedule: { days: [1], time: '08:00', times: ['08:00', '18:00'] } }],
    ['of a webhook', { schedule: null, trigger: { kind: 'webhook', token: 'k' } }],
    ['that waits for something new', { trigger: { kind: 'poll', connectorId: 'gh', tool: 'issues', args: { state: 'open' }, everyMinutes: 15, seen: ['1'] } }],
    ['that waits for a quiet conversation', { trigger: { kind: 'quiet', minutes: 30, fired: [1] } }],
  ])('one %s keeps when it runs as it was', (_, when) => {
    const form1 = form(routine(when))
    const f = { ...form1.opened('z', isChannel, []), days: new Set<number>(), name: 'Other' }
    expect(form1.keepsSchedule).toBe(true)
    expect(form1.canSave(f)).toBe(true)
    const was = form1.existing!
    const { schedule = null, trigger = null } = form1.params(f, 'c', form1.clock([])).routine
    expect({ schedule, trigger }).toEqual({ schedule: was.schedule, trigger: was.trigger })
    expect(form1.moved({ id: 'r', schedule: { time: '08:00' }, nextAt: 1 }, form1.clock([]))).toBeNull()
  })

  test('its next run is said only while it is on, saved and in the form', () => {
    const monthly = { schedule: { days: [], time: '12:00', monthDay: 5 } }
    const next = (existing: Routine | null, enabled: boolean): number | null => form(existing).nextRun(fields({ enabled }))
    expect(next(routine(monthly), true)).toBe(NOON)
    expect(next(routine(monthly), false)).toBeNull()
    // Turned on in the form, it has none until it is saved, whatever it had before.
    expect(next(routine({ ...monthly, enabled: false }), true)).toBeNull()
    expect(next(routine({ ...monthly, enabled: false, nextAt: null }), true)).toBeNull()
    expect(next(null, true)).toBeNull()
  })

  test('turned on or off, it goes whole, and without what it lacks', () => {
    expect(turned(routine(), false)).toEqual({
      routine: { id: 'r', name: 'Morning', agentId: 'a', conversationId: 'c', prompt: 'Sum up', enabled: false, schedule: { days: [1, 2], time: '12:00' } },
    })
    const hook = turned(routine({ schedule: null, trigger: { kind: 'webhook' } }), true).routine
    expect(hook).toMatchObject({ enabled: true, trigger: { kind: 'webhook' } })
    expect(hook).not.toHaveProperty('schedule')
  })
})

describe('the form of a routine', () => {
  test('opens empty on the first agent, and on weekdays at nine', () => {
    expect(form().opened('a', isChannel, [routine()])).toEqual({ ...newRoutine, agentId: 'a' })
    expect(form().opened(undefined, isChannel, []).agentId).toBe('')
  })

  test("opens on the phone's clock, where it posts", () => {
    const f = form(routine({ schedule: { days: [0, 3], time: '01:30', once: true }, nextAt: 90 * 60_000 })).opened('z', isChannel, [])
    expect(f).toMatchObject({ name: 'Morning', agentId: 'a', place: 'c', prompt: 'Sum up', enabled: true, once: true, time: 22 * 60 + 30 })
    expect([...f.days].sort()).toEqual([2, 6])
    expect(form(routine({ conversationId: 'dm-a' })).opened('z', isChannel, []).place).toBe('dm')
  })

  test('is saved with a name, an agent, something to ask and a day', () => {
    expect(form().canSave(fields())).toBe(true)
    for (const missing of [{ name: ' ' }, { agentId: '' }, { prompt: '\n' }, { days: new Set<number>() }]) expect(form().canSave(fields(missing))).toBe(false)
  })

  test("posts in the channel picked, and stays in its own direct conversation, which may be someone else's", () => {
    const [mine, theirs] = [form(), form(routine({ conversationId: 'dm-other' }))]
    expect(mine.conversation(fields({ place: 'c' }), isChannel)).toBe('c')
    expect(mine.conversation(fields(), isChannel)).toBeNull()
    expect(theirs.conversation(fields(), isChannel)).toBe('dm-other')
    expect(theirs.conversation(fields({ agentId: 'b' }), isChannel)).toBeNull()
    expect(form(routine()).conversation(fields(), isChannel)).toBeNull() // it posted in a channel
  })
})
