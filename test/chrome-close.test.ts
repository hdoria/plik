import { createServer, type Server } from 'node:http'
import { existsSync, mkdtempSync, rmSync } from 'node:fs'
import type { AddressInfo } from 'node:net'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest'
import { ChromeBrowsers, hasChrome } from '../src/core/chrome'

const tabOf = (browsers: ChromeBrowsers, id: string) => browsers['tabs'].get(id)!

// How a lane's Chrome leaves from here on, and how long it takes: what a login lost on the way is explained by.
const leaving = (browsers: ChromeBrowsers, id: string): (() => string) => {
  const { proc } = tabOf(browsers, id)
  const from = Date.now()
  let ms = 0
  proc.once('exit', () => {
    ms = Date.now() - from
  })
  return () => `Chrome left after ${ms} ms, with code ${proc.exitCode}, killed by ${proc.signalCode ?? 'nobody'}`
}

// A computer too busy for Chrome to write anything before it is killed: it goes the moment it is asked to close.
const killedOnClosing = (browsers: ChromeBrowsers, id: string): void => {
  const tab = tabOf(browsers, id)
  const send = tab.send.bind(tab)
  tab.send = async (method, ...rest) => {
    if (method === 'Browser.close') {
      tab.proc.kill('SIGKILL')
    }
    return await send(method, ...rest)
  }
}

describe.skipIf(!hasChrome())('closing an agent’s Chrome', () => {
  let server: Server
  let profiles = ''
  let url = ''
  let chrome: ChromeBrowsers

  const titleOf = async (id: string): Promise<string> => {
    const { title } = await chrome.run(id, 'open', { url })
    return title
  }

  beforeAll(async () => {
    server = createServer((req, res) => {
      if (req.url === '/keep-local') {
        res.writeHead(200, { 'content-type': 'text/html' }).end("<title>stored</title><script>localStorage.setItem('site-preference', 'stored')</script>")
        return
      }
      if (req.url === '/read-local') {
        res.writeHead(200, { 'content-type': 'text/html' }).end("<title>loading</title><script>document.title = localStorage.getItem('site-preference') ?? 'empty'</script>")
        return
      }
      if (req.url === '/visit') {
        res.writeHead(200, { 'set-cookie': 'visit=ok; Path=/', 'content-type': 'text/html' }).end('<title>in</title>')
        return
      }
      if (req.url === '/draft') {
        res.writeHead(200, { 'set-cookie': 'login=ok; Path=/; Max-Age=86400', 'content-type': 'text/html' }).end("<title>draft</title><script>addEventListener('beforeunload', (event) => event.preventDefault())</script>")
        return
      }
      if (req.url === '/logout') {
        res.writeHead(200, { 'set-cookie': 'session=; Max-Age=0; Path=/', 'content-type': 'text/html' }).end('<title>out</title>')
        return
      }
      if (req.url === '/login') return void res.writeHead(200, { 'set-cookie': 'session=ok; Max-Age=3600; Path=/', 'content-type': 'text/html' }).end('<title>in</title>')
      const visiting = req.headers.cookie?.includes('visit=ok') === true
      res.writeHead(200, { 'content-type': 'text/html' }).end(`<title>${/session=ok/.test(req.headers.cookie ?? '') ? 'signed in' : 'anonymous'}${visiting ? ', visiting' : ''}</title>`)
    })
    await new Promise<void>((r) => server.listen(0, '127.0.0.1', r))
    url = `http://127.0.0.1:${(server.address() as AddressInfo).port}/`
    profiles = mkdtempSync(join(tmpdir(), 'tucano-chrome-'))
    chrome = new ChromeBrowsers(profiles, () => {})
  })

  afterAll(() => {
    chrome.quit()
    server.close()
  })

  it('keeps a login made just before', async () => {
    await chrome.run('ada', 'open', { url: `${url}login` })
    expect((await chrome.run('ada', 'open', { url })).title).toBe('signed in')
    const how = leaving(chrome, 'ada')
    await chrome.run('ada', 'close')
    const title = await titleOf('ada')
    expect(`${title}. ${how()}`).toMatch(/^signed in\./u)
  }, 60_000)

  it('keeps that login, and not what lasts until it closes, when Chrome is killed before writing it', async () => {
    await chrome.run('cleo', 'open', { url: `${url}login` })
    await chrome.run('cleo', 'open', { url: `${url}visit` })
    await expect(titleOf('cleo')).resolves.toBe('signed in, visiting')
    killedOnClosing(chrome, 'cleo')
    const how = leaving(chrome, 'cleo')
    await chrome.run('cleo', 'close')
    expect(how()).not.toContain('nobody')
    const title = await titleOf('cleo')
    expect(`${title}. ${how()}`).toMatch(/^signed in\./u)
  }, 60_000)

  it('keeps that login when Chrome leaves by itself and the profile does not have it', async () => {
    await chrome.run('fay', 'open', { url: `${url}login` })
    await chrome.run('fay', 'close')
    // As it was found on a loaded computer: gone with no error, and the login nowhere.
    const files = [join(profiles, 'fay', 'Default', 'Cookies'), join(profiles, 'fay', 'Default', 'Network', 'Cookies')].filter((f) => existsSync(f))
    expect(files).toHaveLength(1)
    rmSync(files[0]!, { maxRetries: 10, retryDelay: 200 })
    await expect(titleOf('fay')).resolves.toBe('signed in')
  }, 60_000)

  it('goes on with both after one closed for idling was killed, until it is asked to close', async () => {
    const idle = new ChromeBrowsers(mkdtempSync(join(tmpdir(), 'tucano-chrome-')), () => {}, undefined, undefined, false, 600)
    const killedIdling = async (): Promise<void> => {
      killedOnClosing(idle, 'dan')
      await vi.waitUntil(() => !idle.running('dan'), 30_000)
    }
    try {
      await idle.run('dan', 'open', { url: `${url}login` })
      await idle.run('dan', 'open', { url: `${url}visit` })
      await idle.run('dan', 'open', { url })
      await killedIdling()
      const back = await idle.run('dan', 'snapshot')
      expect(back.title).toBe('signed in, visiting')
      await killedIdling()
      await idle.run('dan', 'close')
      const { title } = await idle.run('dan', 'open', { url })
      expect(title).toBe('signed in')
    } finally {
      idle.quit()
    }
  }, 60_000)

  it.each([
    ['signed out of', 'dora', async () => await chrome.run('dora', 'open', { url: `${url}logout` })],
    ['forgotten', 'gil', async () => await chrome.run('gil', 'forget', { site: '127.0.0.1' })]
  ] as const)('keeps a site %s when Chrome is killed before writing that', async (_, lane, leave) => {
    await chrome.run(lane, 'open', { url: `${url}login` })
    // Closed, this login is in the profile.
    await chrome.run(lane, 'close')
    await expect(titleOf(lane)).resolves.toBe('signed in')
    await leave()
    killedOnClosing(chrome, lane)
    const how = leaving(chrome, lane)
    await chrome.run(lane, 'close')
    const title = await titleOf(lane)
    expect(`${title}. ${how()}`).toMatch(/^anonymous\./u)
  }, 60_000)

  it.each(['Storage.getCookies', 'Network.deleteCookies'])('forgets a site when Chrome closes during %s', async (interrupted) => {
    const lane = `forget-${interrupted}`
    await chrome.run(lane, 'open', { url: `${url}login` })
    await chrome.run(lane, 'open', { url: `${url}keep-local` })
    const tab = tabOf(chrome, lane)
    const send = tab.send.bind(tab)
    let closing: Promise<unknown> | undefined
    tab.send = async (method, ...rest) => {
      if (method === interrupted && closing === undefined) {
        closing = Promise.resolve().then(async () => await chrome.run(lane, 'close'))
        await closing
      }
      return await send(method, ...rest)
    }
    await chrome.run(lane, 'forget', { site: '127.0.0.1' })
    expect(closing).toBeDefined()
    await expect(titleOf(lane)).resolves.toBe('anonymous')
    await expect(chrome.run(lane, 'open', { url: `${url}read-local` })).resolves.toMatchObject({ title: 'empty' })
  }, 60_000)

  it('forgets a site whose page asks before it is left', async () => {
    await chrome.run('draft', 'open', { url: `${url}draft` })
    const tab = tabOf(chrome, 'draft')
    // Chrome only lets a page ask once someone has clicked on it.
    await tab.down({ x: 50, y: 50 })
    await tab.release()
    expect((await tab.cookies()).map((c) => c.name)).toContain('login')
    await chrome.run('draft', 'forget', { site: '127.0.0.1' })
    expect((await tab.cookies()).map((c) => c.name)).not.toContain('login')
  }, 60_000)

  it('uses another browser when its debugging pipe closes before its process exits', async () => {
    const lane = 'closed-pipe'
    await chrome.run(lane, 'open', { url: `${url}login` })
    await chrome.run(lane, 'close')
    await expect(titleOf(lane)).resolves.toBe('signed in')
    const tab = tabOf(chrome, lane)
    const send = tab.send.bind(tab)
    tab.send = async (method, ...rest) => {
      if (method === 'Storage.getCookies') { tab.close() }
      return await send(method, ...rest)
    }
    await chrome.run(lane, 'forget', { site: '127.0.0.1' })
    await expect(titleOf(lane)).resolves.toBe('anonymous')
  }, 60_000)

  it('reports a live browser refusing to forget a site', async () => {
    const lane = 'failed-forget'
    await chrome.run(lane, 'open', { url: `${url}login` })
    const tab = tabOf(chrome, lane)
    const send = tab.send.bind(tab)
    tab.send = async (method, ...rest) => {
      if (method === 'Network.deleteCookies') { throw new Error('Deletion refused') }
      return await send(method, ...rest)
    }
    await expect(chrome.run(lane, 'forget', { site: '127.0.0.1' })).rejects.toThrow('Deletion refused')
    await expect(titleOf(lane)).resolves.toBe('signed in')
  }, 60_000)

  it('brings nothing back to a profile cleared while its Chrome was closing', async () => {
    await chrome.run('eva', 'open', { url: `${url}login` })
    killedOnClosing(chrome, 'eva')
    await Promise.all([chrome.run('eva', 'close'), chrome.run('eva', 'clear')])
    await expect(titleOf('eva')).resolves.toBe('anonymous')
  }, 60_000)

  it('closes a Chrome left idle, and reopens it on the same page, still signed in', async () => {
    const idle = new ChromeBrowsers(mkdtempSync(join(tmpdir(), 'tucano-chrome-')), () => {}, undefined, undefined, false, 600)
    try {
      await idle.run('bia', 'open', { url: `${url}login` })
      await idle.run('bia', 'open', { url: `${url}page` })
      expect(idle.running('bia')).toBe(true)
      idle.stay('bia', 60_000) // a click on it waits for approval
      await new Promise((r) => setTimeout(r, 2000))
      expect(idle.running('bia')).toBe(true)
      const how = leaving(idle, 'bia')
      idle.stay('bia', 0)
      for (let i = 0; i < 150 && idle.running('bia'); i++) await new Promise((r) => setTimeout(r, 200))
      expect(idle.running('bia')).toBe(false)
      // The next ask opens it again where it was: no url given, the page it left.
      const back = await idle.run('bia', 'snapshot')
      expect(back.url).toBe(`${url}page`)
      expect(`${back.title}. ${how()}`).toMatch(/^signed in\./u)
    } finally {
      idle.quit()
    }
  }, 60_000)
})
