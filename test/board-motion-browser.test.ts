// The cards of the board slide, tilt and fly with animations made in code, which the CSS for less motion doesn't reach.
// In the app itself and in a real browser (test/helpers/app-page.ts).
import type { Page } from 'playwright'
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest'
import type { Task } from '../src/shared/types'
import { buildApp, openBrowser, visit } from './helpers/app-page'

declare global {
  interface Window {
    moved?: string[] // the cards that were animated, in order
  }
}

// The whole app opens in each test.
vi.setConfig({ testTimeout: 60_000 })
const browser = await openBrowser()
let files: Map<string, Buffer>
beforeAll(async () => {
  if (browser) files = await buildApp()
}, 120_000)
afterAll(async () => await browser?.close())

const task = (id: string, position: number): Task => ({ createdAt: 1, id, owner: 'bia', position, title: id })
const order = async (page: Page): Promise<(string | undefined)[]> => await page.locator('[data-card^="t:"]').evaluateAll((cards) => cards.map((card) => (card as HTMLElement).dataset['card']))
const moved = async (page: Page): Promise<string[]> => [...new Set(await page.evaluate(() => window.moved!.splice(0)))].sort()
const open = async (reducedMotion: 'no-preference' | 'reduce', use: (page: Page) => Promise<void>): Promise<void> =>
  await visit(browser!, files, { answers: { tasks: [task('water', 1), task('buy', 2)] }, at: '#/board', ready: '[data-card="t:buy"]' }, async (page) => {
    await page.emulateMedia({ reducedMotion })
    await page.evaluate(() => {
      window.moved = []
      const { animate } = Element.prototype
      Element.prototype.animate = function (...how) {
        if (this instanceof HTMLElement && this.matches('.bd-card')) window.moved!.push(this.classList.contains('bd-clone') ? 'in the air' : this.dataset['card']!)
        return animate.apply(this, how)
      }
    })
    await use(page)
  })
// A to-do that comes in on top of the others.
const arrive = async (page: Page): Promise<void> => {
  await page.evaluate((one) => {
    const { answers, tell } = window.appPage!
    ;(answers!.tasks as Task[]).unshift(one)
    tell!({ for: 'bia', type: 'tasks' })
  }, task('new', 0))
  await page.locator('[data-card="t:new"]').waitFor()
}
const drag = async (page: Page): Promise<void> => {
  const [from, to] = [(await page.locator('[data-card="t:water"]').boundingBox())!, (await page.locator('[data-card="t:buy"]').boundingBox())!]
  await page.mouse.move(from.x + 30, from.y + from.height / 2)
  await page.mouse.down()
  await page.mouse.move(to.x + 30, to.y + to.height - 2, { steps: 10 })
  await expect.poll(async () => await order(page)).toEqual(['t:buy', 't:water'])
  await page.mouse.up()
  await expect.poll(async () => await page.locator('.bd-clone, .bd-card.ghost').count()).toBe(0)
}

describe.skipIf(!browser)('the cards of the board', () => {
  it('slide out of the way, tilt and fly home as one is dragged', async () => {
    await open('no-preference', async (page) => {
      await drag(page)
      expect(await moved(page)).toEqual(expect.arrayContaining(['in the air', 't:buy']))
    })
  })

  it('stay still for who asked for less motion, and the card lands all the same', async () => {
    await open('reduce', async (page) => {
      await drag(page)
      expect(await moved(page)).toEqual([])
      expect(await order(page)).toEqual(['t:buy', 't:water'])
    })
  })

  it.each([
    ['reduce', []],
    ['no-preference', ['t:buy', 't:new', 't:water']]
  ] as const)('make room for a new one (motion: %s)', async (motion, cards) => {
    await open(motion, async (page) => {
      await arrive(page)
      expect(await moved(page)).toEqual(cards)
    })
  })

  it('slide from where they are once motion is wanted again', async () => {
    await open('reduce', async (page) => {
      await drag(page)
      await page.emulateMedia({ reducedMotion: 'no-preference' })
      await arrive(page)
      expect(await moved(page)).toEqual(['t:buy', 't:new', 't:water'])
    })
  })
})
