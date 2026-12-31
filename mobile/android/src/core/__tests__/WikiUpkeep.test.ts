import { describe, expect, test } from 'vitest'
import { noWikiUpkeep, wikiModelShown } from '../WikiUpkeep'

describe('the upkeep of the wiki', () => {
  test('is of who administers, and of nobody else', () => {
    expect(noWikiUpkeep(false, true)).toBeNull()
    expect(noWikiUpkeep(false, false)).toBe('member')
  })

  // The app forgets the people then: whoever administered no longer seems to, and would be told the wrong reason.
  test('is of nobody whose access ended, and that is why', () => {
    expect(noWikiUpkeep(true, true)).toBe('signedOut')
    expect(noWikiUpkeep(true, false)).toBe('signedOut')
  })
})

test('the model is a field to who writes it, and text to read to the others, who are told when some of it is only theirs', () => {
  for (const changed of [true, false]) expect(wikiModelShown(null, changed)).toBe('write')
  expect(wikiModelShown('member', false)).toBe('read')
  expect(wikiModelShown('member', true)).toBe('unsaved')
})

test.each([true, false])('the model has no content once server access ends, with a draft: %s', (changed) => {
  expect(wikiModelShown('signedOut', changed)).toBe('unavailable')
})
