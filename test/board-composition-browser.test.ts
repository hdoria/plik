import { expect, it } from 'vitest'
import { buildApp, openBrowser, visit } from './helpers/app-page'

it('leaves mentions, search and shortcuts alone while composing a character', async (ctx) => {
  const browser = await openBrowser()
  if (!browser) return ctx.skip()
  try {
    const at = Date.now()
    await visit(browser, await buildApp(), {
      at: '#/board', ready: '.bd-add input', answers: { tasks: [] },
      snapshot: { messages: [
        { id: 'q', conversationId: 'sales', author: { kind: 'person', id: 'bia' }, text: 'Check prices', at: at - 1000 },
        { id: 'r', conversationId: 'sales', author: { kind: 'agent', id: 'lia' }, text: '', at, run: { replyTo: 'q', status: 'working', steps: [] } }
      ] }
    }, async (page) => {
      const title = page.locator('.bd-add input')
      await title.fill('@l')
      await page.locator('.bd-mention button').first().waitFor()
      for (const key of ['Enter', 'Tab', 'Escape']) {
        await title.dispatchEvent('keydown', { key, isComposing: true })
        expect.soft(await title.inputValue()).toBe('@l')
        expect.soft(await page.locator('.bd-mention').isVisible()).toBe(true)
      }
      await title.press('Enter')
      expect(await title.inputValue()).toBe('@Lia ')

      const search = page.locator('.bd-field input[type=search]')
      await search.fill('abc')
      const prevented = await search.evaluate((input) =>
        !input.dispatchEvent(new KeyboardEvent('keydown', { bubbles: true, cancelable: true, key: 'Escape', isComposing: true }))
      )
      expect.soft(prevented).toBe(true)
      expect.soft(await search.inputValue()).toBe('abc')
      await search.press('Escape')
      expect(await search.inputValue()).toBe('')

      await page.locator('body').dispatchEvent('keydown', { key: '/', isComposing: true })
      expect(await search.evaluate((field) => field === document.activeElement)).toBe(false)

      const card = page.locator('.bd-card[data-card]').first()
      await card.dispatchEvent('keydown', { key: ' ', isComposing: true })
      expect(await page.locator('.bd-side').isVisible()).toBe(false)
      await card.press('Space')
      await page.locator('.bd-side').waitFor()
    })
  } finally {
    await browser.close()
  }
}, 120_000)
