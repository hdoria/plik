// The extension the app writes for Pi (src/core/engines/pi.ts), loaded and run
// here as Pi does it: what it cuts, it cuts by itself, in Pi's own process.
import { mkdtempSync } from 'node:fs'
import { createServer, type Server } from 'node:http'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { piExtension } from '../src/core/engines/pi'
import { L } from '../src/shared/lang'
import { keptAt, longAt } from './helpers/cuts'

type Start = (pi: object) => Promise<void>

const starts = (made: object): made is { default: Start } => 'default' in made && typeof made.default === 'function'

const listen = (server: Server): Promise<string> =>
  new Promise((resolve) => {
    server.listen(0, '127.0.0.1', () => {
      const address = server.address()
      resolve(`http://127.0.0.1:${typeof address === 'object' && address ? address.port : 0}`)
    })
  })

// Written and loaded anew each time: it reads the app's address as it loads.
const load = async (): Promise<void> => {
  const file = piExtension(mkdtempSync(join(tmpdir(), 'pi-extension-')))
  const made: unknown = await import(file)
  if (typeof made !== 'object' || made === null || !starts(made)) throw new Error('the extension came without what Pi calls')
  await made.default({})
}

const cases = (most: number) => ['just before', 'across', 'just after'].map((where, at) => ({ kept: keptAt(most)[at], text: longAt(most)[at], where }))

describe("the app's extension in Pi", () => {
  afterEach(() => {
    vi.unstubAllEnvs()
  })

  it.each(cases(200))("says what it couldn't read with no half of an emoji, $where the cut", async ({ kept, text }) => {
    const app = createServer((_request, response) => {
      response.end(text)
    })
    vi.stubEnv('TUCANO_MCP_URL', await listen(app))
    await expect(load()).rejects.toMatchObject({
      message: `${L('core.engines.pi.invalidAnswerFromTucano')}${kept}`
    })
    app.close()
  })
})
