import { expect, test } from 'vitest'
import { saved, shown, type TextEdit, toSave, typed } from '../ChannelText'

// The same cases as in the iPhone's ChannelTextTests.swift.

/** The field of a channel called `team`, with each of these typed in it, one after the other. */
const over = (...texts: string[]): TextEdit => texts.reduce<TextEdit>((edit, text) => typed(edit, text, 'team'), null)

test('with nothing typed, the field follows what someone else writes, and nothing is sent', () => {
  expect(shown(null, 'team')).toBe('team')
  expect(shown(null, 'sales')).toBe('sales')
  expect(toSave(null, 'sales')).toBeNull()
})

test('what the person typed stays, whatever someone else writes, and the last one to save stands', () => {
  const mine = over('teams', ' deals ')
  expect(shown(mine, 'team')).toBe(' deals ')
  expect(shown(mine, 'sales')).toBe(' deals ')
  expect(toSave(mine, 'team')).toBe('deals')
  expect(toSave(mine, 'sales')).toBe('deals')
  // Someone else wrote the same: it already is as asked.
  expect(toSave(mine, 'deals')).toBeNull()
})

test('a field left empty is a change: that is how a topic goes away', () => {
  expect(shown(over(''), 'team')).toBe('')
  expect(toSave(over(''), 'team')).toBe('')
  expect(toSave(over('   '), 'team')).toBe('')
})

test('typed back to what it was, there is nothing to save, and it follows again', () => {
  expect(over('teams', 'team')).toBeNull()
  expect(toSave(over(' team '), 'team')).toBeNull()
})

test('typed back to what it was after someone else changed it, their text stays, and nothing jumps as the person types', () => {
  const back = typed(over('teams'), 'team', 'sales')
  expect(shown(back, 'sales')).toBe('team')
  expect(toSave(back, 'sales')).toBeNull()
  // On the way to something else, it is only another letter gone.
  expect(toSave(typed(back, 'tea', 'sales'), 'sales')).toBe('tea')
})

test('typed over what someone else wrote, the text from before is a change like any other', () => {
  expect(toSave(typed(typed(null, 'sale', 'sales'), 'team', 'sales'), 'sales')).toBe('team')
})

test('before the channel is here the field is empty, and nothing is sent of what then comes', () => {
  expect(shown(null, '')).toBe('')
  expect(toSave(null, 'team')).toBeNull()
  expect(toSave(typed(typed(null, 'x', ''), '', ''), 'team')).toBeNull()
})

test('once the server took it, saving again leaves what someone else wrote since', () => {
  const taken = saved(over('Our deals'), 'Our deals')
  expect(shown(taken, 'our-deals')).toBe('Our deals')
  expect(toSave(taken, 'our-deals')).toBeNull()
  expect(toSave(taken, 'sales')).toBeNull()
  expect(toSave(typed(taken, 'Our deal', 'sales'), 'sales')).toBe('Our deal')
  // Typed while the answer was on its way: that wasn't taken yet.
  expect(toSave(saved(over('deals', 'deals 2'), 'deals'), 'deals')).toBe('deals 2')
  expect(saved(null, 'deals')).toBeNull()
})
