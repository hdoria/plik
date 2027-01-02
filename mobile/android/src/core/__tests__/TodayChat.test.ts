import { expect, test } from 'vitest'
import { Nav, Route } from '../../app/Nav'

test('a late chat opens in Today without taking over the tab selected meanwhile', () => {
  const nav = new Nav()
  nav.tab = 2
  nav.open(Route.Wiki('Prices'))
  nav.openFromToday('chat')
  expect(nav.tab).toBe(2)
  expect(nav.current.map((entry) => entry.route)).toEqual([Route.Wiki('Prices')])
  nav.tab = 0
  expect(nav.current.map((entry) => entry.route)).toEqual([Route.Chat('chat')])
})

test('opening the same chat from Today twice still opens just one screen', () => {
  const nav = new Nav()
  nav.openFromToday('chat')
  nav.openFromToday('chat')
  expect(nav.current.map((entry) => entry.route)).toEqual([Route.Chat('chat')])
})
