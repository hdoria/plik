import { createElement as h } from 'react'
import { beforeEach, expect, test, vi } from 'vitest'
import { Person } from '../../core/Models'
import { PeopleContent } from '../People'
import { clearScreen, onScreen, type Piece } from './onScreen'

const phone = vi.hoisted(() => ({ store: {} as Record<string, unknown> }))
const named = vi.hoisted(() => (...names: string[]) => Object.fromEntries(names.map((name) => [name, name])))
vi.mock('react', async (original) => ({ ...(await original<object>()), ...(await import('./onScreen')).hooks }))
vi.mock('react-native', () => named('Pressable', 'ScrollView', 'Text', 'View'))
vi.mock('../../app/Nav', () => ({ useNav: () => ({}) }))
vi.mock('../../app/Servers', () => ({ Servers: {} }))
vi.mock('../../app/Store', () => ({ Refusal: class extends Error {}, useStore: () => phone.store }))
vi.mock('../../ui/Components', () => named('PersonFace'))
vi.mock('../../ui/Design', () => ({ ...named('GroupLabel', 'Icon', 'IconTile', 'SoftButton'), Icons: { AutoMirrored: { Rounded: {} } }, card: () => ({}) }))
vi.mock('../../ui/L10n', () => ({ L10n: { locale: 'pt-BR' }, t: (x: string, ...args: unknown[]) => args.reduce<string>((out, arg) => out.replace('%@', String(arg)), x) }))
vi.mock('../../ui/Scaffolds', () => named('Confirm', 'Screen', 'Sheet'))
vi.mock('../../ui/Theme', () => ({ alpha: () => '', body: () => ({}), useTheme: () => ({}) }))
vi.mock('../AiLimits', () => named('AiLimitSheet', 'MyAiUse'))
vi.mock('../Home', () => ({ LocalServersHolder: {} }))
vi.mock('../Invites', () => ({ ...named('InviteMaker', 'InvitesCard', 'SharedInviteCard'), startsInvites: () => false, useInviteAccess: () => ({ rights: () => null }) }))
vi.mock('../Join', () => named('NameSheet'))
vi.mock('../TeamKit', () => named('DropdownMenu', 'MenuChoice', 'Refreshable'))

const me = new Person({ id: 'me', name: 'Me', role: 'admin' })
const olga = new Person({ id: 'olga', name: 'Olga', role: 'owner' })
const leo = new Person({ id: 'leo', name: 'Leo', role: 'member' })
let limits: boolean

const screen = (): Piece[] => onScreen(h('View', {}, h(PeopleContent)))
/** What the menu of each person offers, by their name. */
const menus = (all: Piece[]): Record<string, string[]> => {
  const out: Record<string, string[]> = {}
  for (const { props } of all) if (props.accessibilityLabel?.startsWith('Mais sobre ') === true) out[props.accessibilityLabel.slice(11)] = []
  for (const p of all) {
    if (p.type !== 'MenuChoice') continue
    const row = p.within.findLast((x) => x.type === 'Pressable')!
    const name = String(all.find((x) => x.type === 'Text' && x.within.includes(row))!.props.children)
    out[name]!.push(p.props.title!)
  }
  return out
}
const sheet = (all: Piece[]) => all.find((p) => p.type === 'AiLimitSheet')?.props as { of: string; id: string; name: string; onDismiss: () => void } | undefined

beforeEach(() => {
  clearScreen()
  limits = true
  phone.store = {
    me,
    you: 'me',
    isAdmin: true,
    isOwner: false,
    people: [me, olga, leo],
    person: () => null,
    serves: () => false,
    aiLimits: { get changes() { return limits } },
  }
})

test('an administrator finds the limit of each one, the owner’s too', () => {
  expect(menus(screen())).toEqual({ Olga: ['Limite de IA'], Leo: ['Limite de IA', 'Remover do servidor'] })
})

test('on a server without it, what was there stays', () => {
  limits = false
  expect(menus(screen())).toEqual({ Leo: ['Remover do servidor'] })
})

test('whoever is not an administrator finds nothing to do about anyone, and has their own to read', () => {
  limits = false
  Object.assign(phone.store, { isAdmin: false })
  const all = screen()
  expect(menus(all)).toEqual({})
  expect(all.filter((p) => p.type === 'MyAiUse').map((p) => (p.props as unknown as { me: Person }).me.id)).toEqual(['me'])
})

test('it opens the one of that person, and closes', () => {
  expect(sheet(screen())).toBeUndefined()
  screen().filter((p) => p.props.title === 'Limite de IA')[1]!.props.onClick!()
  expect(sheet(screen())).toMatchObject({ of: 'person', id: 'leo', name: 'Leo' })
  sheet(screen())!.onDismiss()
  expect(sheet(screen())).toBeUndefined()
})

test('it goes with whoever left, and doesn’t come back by itself when they do', () => {
  screen().filter((p) => p.props.title === 'Limite de IA')[1]!.props.onClick!()
  phone.store.people = [me, olga]
  expect(sheet(screen())).toBeUndefined()
  phone.store.people = [me, olga, leo]
  expect(sheet(screen())).toBeUndefined()
})
