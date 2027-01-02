import { expect, it } from 'vitest'
import { buildApp, openBrowser, visit } from './helpers/app-page'

it('distinguishes an unavailable wiki from no matches and keeps other results', async (ctx) => {
  const browser = await openBrowser()
  if (!browser) return ctx.skip()
  try {
    await visit(browser, await buildApp(), {
      at: '#/board', ready: '.bd-add input', unavailable: 'wikiSearch',
      answers: { tasks: [], wikiSearch: [], docSearch: [], searchMessages: [] }
    }, async (page) => {
      await page.keyboard.press('Control+k')
      const search = page.locator('.search')
      await search.getByRole('combobox').fill('quartz')
      const retry = search.getByRole('button', { name: 'Try again' })
      await search.locator('.search__none', { hasText: 'quartz' }).or(retry).waitFor()
      expect(await search.innerText()).toContain('Couldn’t search Wiki')
      expect(await search.innerText()).not.toContain('Nothing matching')

      await page.evaluate(() => {
        window.appPage!.answers!.docSearch = [{ doc: { id: 'd1', name: 'Quartz.pdf' } }]
      })
      await retry.click()
      await search.getByText('Quartz.pdf').waitFor()
      expect(await retry.isVisible()).toBe(true)
      await page.evaluate(() => {
        delete window.appPage!.unavailable
        window.appPage!.held = 'docSearch'
        window.appPage!.answers!.docSearch = []
      })
      await retry.click()
      await page.waitForFunction(() => !!window.appPage?.release)
      expect(await search.getByText('Quartz.pdf').isVisible()).toBe(true)
      await page.evaluate(() => window.appPage!.release!())
      await search.getByText('Nothing matching “quartz”.').waitFor()
      expect(await retry.isVisible()).toBe(false)

      // A lost reply must eventually leave a way to retry. A late reply has no say in that retry.
      await page.evaluate(() => {
        window.appPage!.answers!.wikiSearch = [{ title: 'Quartz notes' }]
      })
      await search.getByRole('combobox').fill('quartz notes')
      await retry.waitFor({ timeout: 25_000 })
      expect(await search.innerText()).toContain('Couldn’t search Documents')
      expect(await search.getByText('Quartz notes', { exact: false }).isVisible()).toBe(true)
      await page.evaluate(() => {
        delete window.appPage!.held
        window.appPage!.release!()
      })
      await retry.click()
      await retry.waitFor({ state: 'hidden' })
      expect(await search.getByText('Quartz notes', { exact: false }).isVisible()).toBe(true)
    })
  } finally {
    await browser.close()
  }
}, 120_000)
