import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { buildApp, openBrowser, visit, type Visit } from './helpers/app-page'

const browser = await openBrowser()
let files: Map<string, Buffer>
beforeAll(async () => {
  if (browser) files = await buildApp()
}, 120_000)
afterAll(async () => await browser?.close())

const info = { kind: 'Topic', summary: 'Our prices', title: 'Prices', updatedAt: 0, updatedBy: 'bia' }
const wiki: Visit = {
  at: '#/wiki/page/Prices',
  ready: '.wk-page__title',
  answers: {
    wiki: { dir: '/wiki', findings: 0, graph: { edges: [], nodes: [{ kind: 'Topic', links: [], title: 'Prices' }] }, kinds: ['Topic'], log: [], pages: [info], pending: 0, recent: [], server: true, sources: 0 },
    wikiChanges: [],
    wikiPage: { ...info, backlinks: [], body: 'Ten.', file: 'Prices.md', hash: 'h1', links: [], meta: {}, missing: [] },
    wikiSave: { title: 'Prices' },
    wikiSchema: 'One sentence.',
    wikiSources: []
  }
}
const field = '.wiki-editor__text'

describe.skipIf(!browser)('the wiki editor when the web app reloads', () => {
  it('restores the text and title, and waits for Save before writing over the original version', async () => {
    await visit(browser!, files, wiki, async (page) => {
      await page.keyboard.press('e')
      await page.locator('.wiki-editor__title').fill('Rates')
      await page.locator(field).fill('Twelve.')
      await page.addInitScript(() => {
        Object.assign(window.appPage!.answers!.wikiPage as object, { body: '\nEleven.\n', hash: 'h2' })
      })
      await page.reload()
      await page.locator(field + ', .wk-page__title').first().waitFor()
      expect(await page.locator(field).count()).toBe(1)
      expect(await page.locator(field).inputValue()).toBe('Twelve.')
      expect(await page.locator('.field__error').textContent()).toContain('changed')
      expect(await page.locator('.wiki-editor__title').inputValue()).toBe('Rates')
      expect(await page.evaluate(() => window.appPage?.asked.some((r) => r.method === 'wikiSave'))).toBe(false)
      await page.getByRole('button', { name: 'Save', exact: true }).click()
      await page.waitForFunction(() => window.appPage?.asked.some((r) => r.method === 'wikiSave'))
      expect(await page.evaluate(() => window.appPage?.asked.find((r) => r.method === 'wikiSave')?.params)).toMatchObject({
        title: 'Rates', body: 'Twelve.', rename: 'Prices', expectedHash: 'h1'
      })
    })
  }, 40_000)

  it('keeps a new page across two reloads and forgets it on Cancel', async () => {
    await visit(browser!, files, wiki, async (page) => {
      await page.keyboard.press('n')
      await page.locator('.wiki-editor__title').fill('New')
      await page.locator(field).fill('A draft.')
      await page.reload()
      expect(await page.locator(field).inputValue()).toBe('A draft.')
      await page.locator(field).fill('Another edit.')
      await page.reload()
      expect(await page.locator(field).inputValue()).toBe('Another edit.')
      await page.getByRole('button', { name: 'Cancel', exact: true }).click()
      await page.locator('.wk-search-btn').waitFor()
      await page.reload()
      await page.locator('.wk-search-btn').waitFor()
      expect(await page.locator(field).count()).toBe(0)
    })
  }, 40_000)

  it.each(['another viewer', 'no access to the page'])('drops the old text with %s', async (reason) => {
    await visit(browser!, files, wiki, async (page) => {
      await page.keyboard.press('e')
      await page.locator(field).fill('My private draft')
      await page.addInitScript((why) => {
        if (why === 'another viewer') window.appPage!.snapshot = { you: 'leo', people: [{ id: 'leo', name: 'Leo', role: 'member', about: '' }] }
        else window.appPage!.answers!.wikiPage = null
      }, reason)
      await page.reload()
      await page.locator(field + ', .wk-page__title, [role="alert"]').first().waitFor()
      expect(await page.locator(field).count()).toBe(0)
      if (reason === 'no access to the page') expect(await page.getByRole('alert').innerText()).toBe('This page is no longer available.')
      expect(await page.getByRole('button', { name: 'Save', exact: true }).count()).toBe(0)
      expect(await page.locator('body').innerText()).not.toContain('My private draft')
      expect(await page.evaluate(() => sessionStorage.getItem('tucano-wiki-reload'))).toBeNull()
    })
  }, 40_000)

  it('keeps a schema edit for the admin and blocks overwriting a newer schema', async () => {
    await visit(browser!, files, wiki, async (page) => {
      await page.getByTitle('Wiki settings').click()
      await page.locator('.wk-settings').getByRole('button', { name: 'Edit', exact: true }).click()
      await page.locator(field).fill('Two sentences.')
      await page.addInitScript(() => { window.appPage!.answers!.wikiSchema = 'Three sentences.' })
      await page.reload()
      expect(await page.locator(field).inputValue()).toBe('Two sentences.')
      expect(await page.getByRole('button', { name: 'Save', exact: true }).isDisabled()).toBe(true)
    })
  }, 40_000)

  it('uses the fresh version when the server already has the same text', async () => {
    await visit(browser!, files, wiki, async (page) => {
      await page.keyboard.press('e')
      await page.locator(field).fill('Eleven.')
      await page.addInitScript(() => {
        Object.assign(window.appPage!.answers!.wikiPage as object, { body: '\nEleven.\n', hash: 'h2' })
      })
      await page.reload()
      await page.locator(field).fill('Twelve.')
      await page.getByRole('button', { name: 'Save', exact: true }).click()
      await page.waitForFunction(() => window.appPage?.asked.some((r) => r.method === 'wikiSave'))
      expect(await page.evaluate(() => window.appPage?.asked.find((r) => r.method === 'wikiSave')?.params)).toMatchObject({ expectedHash: 'h2' })
    })
  }, 40_000)

  it('does not reopen the schema after the admin loses permission', async () => {
    await visit(browser!, files, wiki, async (page) => {
      await page.getByTitle('Wiki settings').click()
      await page.locator('.wk-settings').getByRole('button', { name: 'Edit', exact: true }).click()
      await page.locator(field).fill('Two sentences.')
      await page.addInitScript(() => {
        window.appPage!.snapshot = { you: 'bia', people: [{ id: 'bia', name: 'Bia', role: 'member', about: '' }] }
      })
      await page.reload()
      await page.locator('.wk-search-btn').waitFor()
      expect(await page.locator(field).count()).toBe(0)
    })
  }, 40_000)
})
