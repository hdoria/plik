import { expect, test } from 'vitest'
import { firstLetter, initials } from '../Initials'

test.each([
  ['Ana Lima Souza', 'AL'],
  ['  ana  ', 'A'],
  ['érica', 'É'],
  ['Ana 🌱', 'A🌱'],
  ['🌱Ana 😀Lima', '🌱😀'],
  ['', ''],
])('the initials of "%s" are "%s"', (name, letters) => {
  expect(initials(name)).toBe(letters)
})

test('the first letter of a name is an emoji when it begins with one', () => {
  expect(['Ana', '🌱 Ana', ''].map(firstLetter)).toEqual(['A', '🌱', ''])
})
