import { describe, expect, test } from 'vitest'
import { ModelSaves, type UnsavedModel, noWikiUpkeep, wikiModelShown } from '../WikiUpkeep'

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
  expect(wikiModelShown('signedOut', changed, true)).toBe('unavailable')
})

test('what was written over a model that somebody changed since is to copy, and not to save over theirs', () => {
  for (const no of [null, 'member'] as const) expect(wikiModelShown(no, true, true)).toBe('unsaved')
})

describe('the model whose screen was left while it was saved', () => {
  const refused: UnsavedModel = { text: 'Two things.', over: 'One thing.', why: 'It is too long.', told: 'Not saved' }
  const unknown: UnsavedModel = { ...refused, why: null }

  test('comes back once, with why it isn’t saved', () => {
    const saves = new ModelSaves()
    expect(saves.keep(saves.send(refused.text), refused)).toBe(true)
    expect(saves.unsaved).toEqual(refused)
    expect(saves.open('One thing.')).toEqual({ text: 'Two things.', why: 'It is too long.', unsure: false, moved: false })
    expect(saves.open('One thing.')).toEqual({ text: 'One thing.', why: null, unsure: false, moved: false })
  })

  test('with no answer, comes back as a doubt, and doesn’t come when the server had it after all', () => {
    const saves = new ModelSaves()
    saves.keep(saves.send(unknown.text), unknown)
    expect(saves.open('One thing.')).toEqual({ text: 'Two things.', why: null, unsure: true, moved: false })
    saves.keep(saves.send(unknown.text), unknown)
    expect(saves.open('Two things.')).toEqual({ text: 'Two things.', why: null, unsure: false, moved: false })
    expect(saves.unsaved).toBeNull()
  })

  test.each([['refused', refused], ['with no answer', unknown]])('%s, and changed by somebody since, says so', (_, mine) => {
    const saves = new ModelSaves()
    saves.keep(saves.send(mine.text), mine)
    expect(saves.open('Somebody’s.')).toEqual({ text: 'Two things.', why: mine.why, unsure: mine.why === null, moved: true })
  })

  test('over another text of this person, which the server had after all, is nobody else’s change', () => {
    const saves = new ModelSaves()
    saves.send('Two things.')
    saves.keep(saves.send('Three things.'), { ...refused, text: 'Three things.' })
    expect(saves.open('Two things.')).toEqual({ text: 'Three things.', why: 'It is too long.', unsure: false, moved: false })
    // In the next access, it is somebody's again.
    saves.left()
    saves.keep(saves.send('Three things.'), { ...refused, text: 'Three things.' })
    expect(saves.open('Two things.').moved).toBe(true)
  })

  test('is what the last save says, and not one before it', () => {
    const saves = new ModelSaves()
    const first = saves.send('Two things.')
    const second = saves.send('Two things.')
    expect([saves.keep(first, refused), saves.unsaved]).toEqual([false, null])
    expect(saves.keep(second, unknown)).toBe(true)
    // Another one goes out: what waited stays, as the person was told, until that one isn't saved either.
    const third = saves.send('Three things.')
    expect(saves.unsaved).toEqual(unknown)
    saves.keep(third, { ...refused, text: 'Three things.' })
    expect(saves.unsaved?.text).toBe('Three things.')
  })

  test('leaves nothing once the access ends, not even what was still on its way', () => {
    const saves = new ModelSaves()
    saves.keep(saves.send(refused.text), refused)
    saves.left()
    expect(saves.unsaved).toBeNull()
    const late = saves.send('Two things.')
    saves.left()
    expect([saves.keep(late, refused), saves.unsaved]).toEqual([false, null])
  })
})
