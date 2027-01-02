// Who has no picture shows their initials. An emoji in the name takes two places in a string: cut by place, half of it is
// drawn as a broken box.
import { createElement } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { describe, expect, it } from 'vitest'
import { initialsOf } from '../src/renderer/src/components/WhatsAppParts'
import { WorkspaceMark } from '../src/renderer/src/components/Workspaces'
import { firstLetter, initials } from '../src/renderer/src/store'

describe('the initials of a name', () => {
  it.each([
    ['Ana Lima Souza', 'AL', 'AL'],
    ['ana', 'A', 'AN'],
    ['Ana 🌱', 'A🌱', 'A🌱'],
    ['🌱Ana 😀Lima', '🌱😀', '🌱😀'],
    ['🌱', '🌱', '🌱'],
    ['A🌱', 'A', 'A🌱'],
    ['', 'EU', '?']
  ])('of "%s" are "%s" for a person and "%s" for a WhatsApp chat, with each emoji whole', (name, person, chat) => {
    expect(initials(name)).toBe(person)
    expect(initialsOf(name)).toBe(chat)
  })

  it('of a workspace or a connector is its first letter, or its first emoji', () => {
    expect(['Team', '🌱 Team', ''].map(firstLetter)).toEqual(['T', '🌱', ''])
    expect(renderToStaticMarkup(createElement(WorkspaceMark, { className: 'mark', name: '🌱 Team' }))).toContain('>🌱</span>')
  })
})
