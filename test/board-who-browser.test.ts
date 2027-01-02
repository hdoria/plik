// Who does an open to-do: a press beside the agents picked the first of them, since a label over many buttons presses the
// first, and lends it its name. In the app itself and in a real browser (test/helpers/app-page.ts).
import type { Page } from 'playwright'
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest'
import type { Task } from '../src/shared/types'
import { buildApp, openBrowser, visit } from './helpers/app-page'

// The whole app opens in each test.
vi.setConfig({ testTimeout: 60_000 })
const browser = await openBrowser()
let files: Map<string, Buffer>
beforeAll(async () => {
  if (browser) files = await buildApp()
}, 120_000)
afterAll(async () => await browser?.close())

const WATER: Task = { createdAt: 1, id: 'water', owner: 'bia', position: 1, title: 'Water the plants' }
const CARD = '[data-card="t:water"]'
// The agent of each change that was sent to be saved.
const picked = async (page: Page): Promise<(string | undefined)[]> =>
  await page.evaluate(() => window.appPage!.asked.filter(({ method }) => method === 'saveTask').map(({ params }) => (params as { task: { agentId?: string } }).task.agentId))
const open = async (task: Task, use: (page: Page) => Promise<void>): Promise<void> =>
  await visit(browser!, files, { answers: { saveTask: { ...task, agentId: 'lia' }, tasks: [task] }, at: '#/board', ready: CARD }, async (page) => {
    await page.locator(CARD).click()
    await page.locator('.bd-pick button').first().waitFor()
    // The panel slides in.
    await page.evaluate(async () => {
      const ending = document.getAnimations().filter((one) => one.effect?.getComputedTiming().endTime !== Infinity)
      await Promise.allSettled(ending.map((one) => one.finished))
    })
    await use(page)
  })
const pressBeside = async (page: Page, where: 'words' | 'space'): Promise<void> => {
  const words = (await page.getByText('Who does it', { exact: true }).boundingBox())!
  const [one, two] = [(await page.locator('.bd-pick button').nth(0).boundingBox())!, (await page.locator('.bd-pick button').nth(1).boundingBox())!]
  if (where === 'words') return await page.mouse.click(words.x + 10, words.y + 7)
  expect(two.x).toBeGreaterThan(one.x + one.width)
  await page.mouse.click((one.x + one.width + two.x) / 2, one.y + one.height / 2)
}

describe.skipIf(!browser)('who does an open to-do', () => {
  it.each(['words', 'space'] as const)('is nobody still after a press on the %s beside the agents', async (where) => {
    await open(WATER, async (page) => {
      await pressBeside(page, where)
      // What a press picks is sent at once: this one, made after, is the only one.
      await page.locator('.bd-pick button').nth(1).click()
      await expect.poll(async () => await picked(page)).toEqual(['lia'])
    })
  })

  it('stays who was picked', async () => {
    await open({ ...WATER, agentId: 'lia' }, async (page) => {
      await pressBeside(page, 'words')
      await pressBeside(page, 'space')
      expect(await picked(page)).toEqual([])
    })
  })

  it('is asked of a group, where each agent has its own name', async () => {
    await open({ ...WATER, agentId: 'lia' }, async (page) => {
      const group = page.getByRole('group', { exact: true, name: 'Who does it' })
      expect(await group.getByRole('button').count()).toBe(2)
      expect(await group.getByRole('button', { name: 'Caio', pressed: false }).count()).toBe(1)
      expect(await group.getByRole('button', { name: 'Lia', pressed: true }).count()).toBe(1)
    })
  })
})
