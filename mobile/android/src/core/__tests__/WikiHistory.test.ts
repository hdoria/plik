import { expect, test } from 'vitest'
import { WikiVersion } from '../Models'
import { wikiHistory } from '../WikiHistory'

test('only a successful empty read means a page has no versions', async () => {
  expect(await wikiHistory(async () => { throw new Error('offline') })).toBeNull()
  expect(await wikiHistory(async () => [])).toEqual([])
})

test('a retry can return versions, newest first', async () => {
  const older = new WikiVersion({ id: 1, at: 10 })
  const newer = new WikiVersion({ id: 2, at: 20 })
  let attempts = 0
  const read = async () => {
    if (++attempts === 1) throw new Error('offline')
    return [older, newer]
  }
  expect(await wikiHistory(read)).toBeNull()
  expect(await wikiHistory(read)).toEqual([newer, older])
  expect(attempts).toBe(2)
})
