import { existsSync } from 'node:fs'
import { chromium } from 'playwright'
import type { Browser } from 'playwright'
import { expect, it, vi } from 'vitest'
import { FIXTURE_PAGE, fixturePage, untilReady } from './helpers/fixture-page'

// Layout needs a real browser: the one TUCANO_BROWSER_CHANNEL names, otherwise Playwright's Chromium when this machine
// has it, otherwise the Chrome installed; with none, skipped.
const launch = async (): Promise<Browser | undefined> => {
  const asked = process.env.TUCANO_BROWSER_CHANNEL ?? ''
  const found = asked !== '' || existsSync(chromium.executablePath())
  const channel = found ? asked : 'chrome'
  try {
    return await chromium.launch(channel === '' ? {} : { channel })
  } catch (error) {
    // One that was asked for, or that is there, and doesn't open is a failure, not a reason to skip.
    if (found) {
      throw error
    }
    return undefined
  }
}
const browser = await launch()
vi.setConfig({ expect: { poll: { timeout: 10_000 } }, testTimeout: 120_000 })

it.skipIf(!browser)('preserves a retained passage across prefix eviction without changing folding or following', async () => {
  try {
    const serve = await fixturePage('test/fixtures/thought-boundary.tsx', code => `<html><body><div id="root"></div>${code}</body></html>`)
    const page = await browser!.newPage({ viewport: { width: 900, height: 880 } })
    const errors: string[] = []
    page.on('pageerror', error => errors.push(error.message))
    await serve(page.context())
    await untilReady(page, 'window.emitThought', async () => {
      await page.goto(FIXTURE_PAGE)
      await page.waitForFunction(() => typeof (window as any).emitThought === 'function')
    })
    await page.evaluate(() => (window as any).emitThought(Array.from({ length: 1000 }, (_, i) => `${String(i).padStart(4, '0')} retained line.\n`).join('')))
    const box = page.locator('.thought__text')
    await expect.poll(() => box.textContent()).toContain('0999 retained line.')
    await page.evaluate(() => {
      const box = document.querySelector('.thought__text')!
      const text = box.firstChild!
      const offset = text.textContent!.indexOf('0500 retained line.')
      const range = document.createRange()
      range.setStart(text, offset)
      range.setEnd(text, offset + 1)
      box.scrollTop += range.getBoundingClientRect().top - box.getBoundingClientRect().top - 40
      box.dispatchEvent(new Event('scroll', { bubbles: true }))
    })
    const top = () => page.evaluate(() => {
      const text = document.querySelector('.thought__text')!.firstChild!
      const offset = text.textContent!.indexOf('0500 retained line.')
      const range = document.createRange()
      range.setStart(text, offset)
      range.setEnd(text, offset + 1)
      return range.getBoundingClientRect().top
    })
    const before = await top()
    await page.evaluate(() => (window as any).emitThought('x'.repeat(1000)))
    await expect.poll(() => box.textContent()).toContain('x'.repeat(1000))
    await expect.poll(async () => Math.abs(await top() - before)).toBeLessThan(1)
    await page.evaluate(() => (window as any).emitThought('y'.repeat(1000)))
    await expect.poll(() => box.textContent()).toContain('y'.repeat(1000))
    await expect.poll(async () => Math.abs(await top() - before)).toBeLessThan(1)
    expect(await box.evaluate(el => el.scrollWidth - el.clientWidth)).toBe(0)
    await page.evaluate(() => {
      const el = document.querySelector('.thought__text')!
      el.scrollTop = el.scrollHeight
      el.dispatchEvent(new Event('scroll', { bubbles: true }))
      ;(window as any).emitThought('\nThe stream continues.')
    })
    await expect.poll(() => box.textContent()).toContain('The stream continues.')
    await expect.poll(() => box.evaluate(el => el.scrollHeight - el.scrollTop - el.clientHeight)).toBeLessThan(2)
    await page.locator('.thought__head').click()
    await expect.poll(() => box.count()).toBe(0)
    await page.evaluate(() => (window as any).emitThought(' Still folded.'))
    await expect.poll(() => box.count()).toBe(0)
    await page.locator('.thought__head').click()
    await expect.poll(() => box.count()).toBe(1)
    await page.evaluate(() => (window as any).setWorking(false))
    expect(await page.locator('.thought__head').getAttribute('aria-expanded')).toBe('true')
    await page.evaluate(() => (window as any).setThinking(false))
    await expect.poll(() => page.locator('.thought').count()).toBe(0)
    expect(errors).toEqual([])
  } finally {
    await browser!.close()
  }
})
