import { expect, test } from 'vitest'
import { Memory, Routine } from '../Models'
import { type AskedOfState, stateShows } from '../StateDoubt'

const state = {
  memories: [Memory.decode({ confirmedAt: 5, id: 'kept' }), Memory.decode({ id: 'old', state: 'forgotten' })],
  routines: [Routine.decode({ agentId: 'a', enabled: true, id: 'r', name: 'R', watchers: ['me'] })],
}

const cases: [string, AskedOfState, boolean][] = [
  ['a routine that is on', { id: 'r', kind: 'routine', on: true }, true],
  ['a routine that is still on', { id: 'r', kind: 'routine', on: false }, false],
  ['a routine that is gone', { id: 'none', kind: 'routine', on: false }, false],
  ['one of who is told', { by: 'me', id: 'r', kind: 'watch', on: true }, true],
  ['one no longer told', { by: 'other', id: 'r', kind: 'watch', on: false }, true],
  ['one still told', { by: 'me', id: 'r', kind: 'watch', on: false }, false],
  ['nobody in particular', { by: null, id: 'r', kind: 'watch', on: false }, false],
  ['a memory forgotten', { id: 'old', kind: 'forget' }, true],
  ['a memory still kept', { id: 'kept', kind: 'forget' }, false],
  ['a memory that is not there', { id: 'none', kind: 'purge' }, true],
  ['a memory still there', { id: 'old', kind: 'purge' }, false],
  ['a memory confirmed since', { id: 'kept', kind: 'confirm', since: 4 }, true],
  ['a memory confirmed before', { id: 'kept', kind: 'confirm', since: 5 }, false],
]

test.each(cases)('the state after a change with no answer: %s', (_name, asked, shown) => {
  expect(stateShows(asked, state)).toBe(shown)
})
