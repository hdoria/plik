import { expect, test } from 'vitest'
import { Cover, Finger, Standing, Stops } from '../Standing'

test('a card takes no decision when it has just come up, nor when what is around it has just changed', () => {
  const card = new Standing()
  expect(card.takes(10_000)).toBe(false)
  card.seen('p1,p2', 1000)
  expect([card.takes(1000), card.takes(1599), card.takes(1600)]).toEqual([false, false, true])
  // Drawn again with the same around it, it goes on as it was.
  card.seen('p1,p2', 1700)
  expect(card.takes(1700)).toBe(true)
  card.seen('p2', 2000)
  expect([card.takes(2024), card.takes(2599), card.takes(2600)]).toEqual([false, false, true])
})

test('nor when it has just been moved with the same ones around it', () => {
  const [card, place] = [new Standing(), new Standing()]
  card.seen('', 1000)
  expect(card.takes(9000, place)).toBe(false)
  place.seen('636', 1100)
  expect([1600, 1700].map((now) => card.takes(now, place))).toEqual([false, true])
  place.seen('700', 5000)
  expect([5100, 5599, 5600].map((now) => card.takes(now, place))).toEqual([false, false, true])
  // Nor is it enough that it stands where the other was.
  card.seen('p2', 9000)
  expect([9100, 9600].map((now) => card.takes(now, place))).toEqual([false, true])
})

test('what was under a menu takes no tap when it has just come in sight, nor one from before it did', () => {
  const cover = new Cover()
  expect(cover.takes(0)).toBe(true)
  cover.left(1000)
  expect([900, 1000, 1599, 1600].map((now) => cover.takes(now))).toEqual([false, false, false, true])
  cover.left(5000)
  expect([5150, 5600].map((now) => cover.takes(now))).toEqual([false, true])
})

test.each([0, 171, null])('what is over the screen and did not say yet that it left holds back a tap wherever it falls (%s)', (y) => {
  const cover = new Cover()
  cover.left(1000, 170)
  cover.came(5000)
  expect(cover.takes(9000, y)).toBe(false)
  cover.left(9020)
  expect([9010, 9619, 9620].map((now) => cover.takes(now, y))).toEqual([false, false, true])
})

test('with no word that it left, the first tap from after it came says so, and one of its own after that is heard', () => {
  const cover = new Cover()
  cover.came(5000)
  // The finger went down before it came: that one says nothing of when it left.
  expect(cover.takes(4990)).toBe(false)
  expect([9000, 9150, 9599, 9600].map((now) => cover.takes(now))).toEqual([false, false, false, true])
  // The next time it comes it holds back a tap again.
  cover.came(15_000)
  expect(cover.takes(20_000)).toBe(false)
})

test('what covered only a part of the screen holds back only the taps of a finger there', () => {
  const bar = new Cover()
  bar.left(1000, 170)
  expect([0, 170, 171, null].map((y) => bar.takes(1150, y))).toEqual([false, false, true, true])
  expect([0, null].map((y) => bar.takes(1600, y))).toEqual([true, true])
  // What covers all of it next holds back every tap again.
  bar.left(5000)
  expect([0, 171].map((y) => bar.takes(5150, y))).toEqual([false, false])
})

test('a finger says where it is while it is down, and with others down too, where the first of them is', () => {
  const finger = new Finger()
  expect(finger.y).toBe(null)
  finger.down(1000, false, 70)
  finger.down(1100, true, 600)
  expect(finger.y).toBe(70)
  finger.up()
  expect(finger.y).toBe(null)
  finger.down(2000)
  expect(finger.y).toBe(null)
})

test('a tap is from when the finger went down, however late the app gets to it', () => {
  const finger = new Finger()
  finger.down(1000)
  expect(finger.tapped(1900)).toBe(1000)
  finger.down(2000)
  expect(finger.tapped(2050)).toBe(2000)
})

test('with others down too, it is from when the first of them went down', () => {
  const finger = new Finger()
  finger.down(1000)
  finger.down(1500, true)
  expect(finger.tapped(1900)).toBe(1000)
  // Nobody heard the first one: the next is the oldest time there is.
  finger.up()
  finger.down(2000, true)
  expect(finger.tapped(2900)).toBe(2000)
  finger.down(3000)
  expect(finger.tapped(3900)).toBe(3000)
})

test('a tap with no finger, as a screen reader or a keyboard gives, is from now', () => {
  const finger = new Finger()
  expect(finger.tapped(500)).toBe(500)
  finger.down(1000)
  finger.up()
  expect(finger.tapped(1900)).toBe(1900)
})

test('a time that cannot be of this tap is not used', () => {
  const finger = new Finger()
  finger.down(1_700_000_000_000)
  expect(finger.tapped(1900)).toBe(1900)
  finger.down(Number.NaN)
  expect(finger.tapped(1900)).toBe(1900)
})

test.each([
  ['with the first one gone', 'r1,r2', 'r2'],
  ['with the first one still there, moved by one that has just begun', 'r1', 'r1,r2'],
])('the second tap of a double one does not stop the reply that came to the place of the first, %s', (_, before, after) => {
  const stops = new Stops()
  expect(stops.takes('r1', before, 1000)).toBe(true)
  expect([1200, 1599, 1600].map((now) => stops.takes('r2', after, now))).toEqual([false, false, true])
})

test('a quick tap on each stops both while both are where they were, and one that did not stop is asked again', () => {
  const stops = new Stops()
  const taps: [string, string, number][] = [['r1', 'r1,r2', 1000], ['r2', 'r1,r2', 1200], ['r2', 'r1,r2,r3', 1300]]
  expect(taps.map((tap) => stops.takes(...tap))).toEqual([true, true, true])
})

test('the list changes by itself, and a tap right after that still stops', () => {
  const stops = new Stops()
  expect(stops.takes('r1', 'r1', 100)).toBe(true)
  // The one stopped long ago is gone, and another has just begun.
  expect(stops.takes('r2', 'r2', 5000)).toBe(true)
})
