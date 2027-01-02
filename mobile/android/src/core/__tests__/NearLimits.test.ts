import { describe, expect, test } from 'vitest'
import { InboxBook } from '../InboxBook'
import { Inbox, type JSON, type NearLimit, Question } from '../Models'
import { countOf, needId, needsOf } from '../Needs'

// The month's limits on AI use that are near, for whoever runs the installation. The iPhone's app has the same cases (NearLimitsTests.swift).

const ofAgent = { of: 'agent', id: 'a', name: 'Ana', limit: 1000, used: 850 }
const ofPerson = { of: 'person', id: 'p', name: 'Bia', limit: 1000, used: 300, short: true }
const ofAll = { of: 'installation', limit: 9_000_000, used: 12_000_000 }
const inbox = (limits?: JSON): Inbox => Inbox.decode({ approvals: [], questions: [{ id: 'q1', agentId: 'a', text: 'Which?', state: 'open' }], ...(limits !== undefined && { limits }) })
const near = (...limits: JSON[]): NearLimit[] => inbox(limits).limits
const names = (b: InboxBook): string[] | undefined => b.shown?.limits.map((l) => l.name || 'all')

describe('what the server says of them', () => {
  test('comes whole: whose, how much is gone, and whether a call didn’t fit', () => {
    expect(near(ofAgent, ofPerson, ofAll).map(({ of, id, name, limit, used, short, percent }) => [of, id, name, limit, used, short, percent])).toEqual([
      ['agent', 'a', 'Ana', 1000, 850, false, 85],
      ['person', 'p', 'Bia', 1000, 300, true, 30],
      ['installation', '', '', 9_000_000, 12_000_000, false, 100],
    ])
  })

  test.each([['no field', undefined], ['none', []], ['a word', 'many'], ['null', null]])('with %s, none is near, and the questions stay', (_, limits) => {
    const read = inbox(limits as JSON | undefined)
    expect([read.limits, read.questions.map((q) => q.id)]).toEqual([[], ['q1']])
  })

  test('one that can’t be read is left out, and the others stay', () => {
    const { used: _, ...noUse } = ofAgent
    const { name: __, ...noName } = ofPerson
    expect(near(noUse, noName, { ...ofAgent, of: 'team' }, { ...ofAgent, limit: 0 }, { ...ofAgent, limit: '9' }, 'x', ofAll).map((l) => l.of)).toEqual(['installation'])
  })

  test('another number is another limit, and so is another one’s', () => {
    const keys = near(ofAgent, { ...ofAgent, limit: 2000 }, { ...ofAgent, id: 'b' }, { ...ofAgent, of: 'person' }, ofAll).map((l) => l.key)
    expect(new Set(keys).size).toBe(5)
    expect(near({ ...ofAgent, used: 990, name: 'Ana B' })[0]!.key).toBe(keys[0])
  })
})

test('among all that waits they are one card, after the rest, and each one counts', () => {
  const rest = { asked: [Question.decode({ id: 'q1', agentId: 'a', text: 'Which?', state: 'open' })], proposals: [], documents: [], wiki: null, room: null }
  const needs = needsOf({ ...rest, limits: near(ofAgent, ofPerson, ofAll) })
  expect([needs.map(needId), countOf(needs)]).toEqual([['kq1', 'l'], 4])
  expect([needsOf({ ...rest, limits: [] }).map(needId), countOf(needsOf({ ...rest, limits: [] }))]).toEqual([['kq1'], 1])
})

describe('one dismissed from here', () => {
  const open = (): InboxBook => {
    const b = new InboxBook()
    b.asking()
    b.opened(inbox([ofAgent, ofPerson]), 0)
    return b
  }

  test('leaves at once, and no answer from before that brings it back, whatever way it comes', () => {
    const b = open()
    const old = b.ask()!
    b.dismissedLimit(b.shown!.limits[0]!)
    expect(names(b)).toEqual(['Bia'])
    expect(b.ended(old, inbox([ofAgent, ofPerson]), 0, true)).toBe('again')
    expect(names(b)).toEqual(['Bia'])
    b.told(inbox([ofAgent, ofPerson]), 0)
    expect(names(b)).toEqual(['Bia'])
    b.asking()
    b.opened(inbox([ofAgent, ofPerson, ofAll]), 0)
    expect(names(b)).toEqual(['Bia', 'all'])
  })

  test('the same limit is near again next month: a read asked for after it shows it', () => {
    const b = open()
    b.dismissedLimit(b.shown!.limits[0]!)
    b.ended(b.ask()!, inbox([ofPerson]), 0, true)
    expect(names(b)).toEqual(['Bia'])
    b.ended(b.ask()!, inbox([ofAgent, ofPerson]), 0, true)
    expect(names(b)).toEqual(['Ana', 'Bia'])
  })

  test('says nothing of the next session', () => {
    const b = open()
    b.dismissedLimit(b.shown!.limits[0]!)
    b.left()
    b.asking()
    b.opened(inbox([ofAgent]), 0)
    expect(names(b)).toEqual(['Ana'])
  })
})
