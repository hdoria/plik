import { describe, expect, test } from 'vitest'
import { KeptFiles } from '../KeptFiles'

describe('what was brought of the files on the screens', () => {
  test('goes with the file, and one that ends coming after it went, or was never there, is not kept', () => {
    const files = new KeptFiles<string>()
    files.only(['a', 'b'])
    files.put('a', 'A')
    files.put('b', 'B')
    files.only(['b', 'c'])
    files.put('a', 'late')
    files.put('x', 'X')
    expect(['a', 'b', 'c', 'x'].map((path) => files.get(path))).toEqual([null, 'B', null, null])
    files.only(['a', 'b'])
    expect(files.get('a')).toBeNull() // back, it is brought again
    files.only([])
    expect(files.get('b')).toBeNull()
  })

  test('within what they may weigh together, the ones used last stay', () => {
    const files = new KeptFiles<string>(5, (text) => text.length)
    files.only(['a', 'b', 'c', 'd'])
    files.put('a', 'AA')
    files.put('b', 'BB')
    files.get('a')
    files.put('c', 'CC')
    expect(['a', 'b', 'c'].map((path) => files.get(path))).toEqual(['AA', null, 'CC'])
    files.put('c', 'C')
    files.put('b', 'BB')
    expect(['a', 'b', 'c'].map((path) => files.get(path))).toEqual(['AA', 'BB', 'C'])
    files.put('d', 'too much for the rest')
    expect(['a', 'b', 'c', 'd'].map((path) => files.get(path))).toEqual([null, null, null, 'too much for the rest'])
    files.only(['a', 'b'])
    files.put('a', 'AA')
    files.put('b', 'BBB')
    expect(['a', 'b'].map((path) => files.get(path))).toEqual(['AA', 'BBB'])
  })
})
