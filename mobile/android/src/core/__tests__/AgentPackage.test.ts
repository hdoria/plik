import { readFileSync } from 'node:fs'
import { inspect } from 'node:util'
import { describe, expect, test } from 'vitest'
import { AGENT_FILE, AGENT_PACKAGE, FilePreview, type FileSource, ImportDesk } from '../AgentTransfer'
import type { JSON } from '../Models'

/** A server that answers at once, and keeps what it was asked. */
function serving(answer: JSON) {
  const asked: { method: string; params: Readonly<Record<string, JSON>> }[] = []
  const line = {
    agents: [],
    reload: async () => {},
    request: async (method: string, params: Record<string, JSON>) => {
      asked.push({ method, params })
      return method === 'previewAgentFile' ? answer : { agents: [{ id: 'n1', name: 'Faro' }], skills: 0 }
    },
  }
  return { asked, desk: new ImportDesk(line) }
}
const source = (bytes: number[] | Uint8Array, name?: string, size = bytes.length): FileSource => ({ name, size, bytes: async () => Uint8Array.from(bytes) })
const faro: Record<string, JSON> = {
  agents: [{ effort: 'low', handle: 'faro', instructions: 'Responda.', look: {}, name: 'Faro', role: '', skills: [] }],
  left: [],
  once: true,
  skills: [],
}

describe('the package of another app', () => {
  test('is as the server takes it', () => {
    // Read, not imported: what it imports in turn asks for a package that this app doesn't install.
    const server = readFileSync(new URL('../../../../../src/shared/agent-transfer.ts', import.meta.url), 'utf8')
    const [, bytes = '', start] = /AGENT_FILE_PACKED = \{\s*bytes: ([\d_]+),\s*start: "([^"]+)",\s*\}/.exec(server) ?? []
    expect(AGENT_PACKAGE).toEqual({ bytes: Number(bytes.replaceAll('_', '')), start })
  })

  test.each([[0], [1], [2], [3]])('goes whole, as it is, and the import sends what was shown (%i bytes after the first two)', async (more) => {
    const { asked, desk } = serving({ ...faro, from: 'openclaw', out: [] })
    const bytes = [0x1f, 0x8b, 0xff, 0xfb, 0xf0].slice(0, 2 + more)
    await desk.pick(source(bytes))
    const text = `data:application/gzip;base64,${Buffer.from(bytes).toString('base64')}`
    expect(asked).toMatchObject([{ method: 'previewAgentFile', params: { text } }])
    await desk.confirm()
    expect(asked[1]).toMatchObject({ method: 'importAgentFile', params: { text } })
    expect(desk.done).toEqual([{ id: 'n1', name: 'Faro' }])
  })

  test('over its size it is not sent, and is told from a long text', async () => {
    const { asked, desk } = serving(faro)
    const big = new Uint8Array(AGENT_PACKAGE.bytes + 1)
    big.set([0x1f, 0x8b])
    await expect(desk.pick(source(big))).rejects.toMatchObject({ problem: 'packed' })
    // Too big to read: its name says what it is.
    await expect(desk.pick(source([], 'triage.TGZ', AGENT_FILE.bytes + 1))).rejects.toMatchObject({ problem: 'packed' })
    await expect(desk.pick(source([], 'agents.json', AGENT_FILE.bytes + 1))).rejects.toMatchObject({ problem: 'long' })
    expect(asked).toEqual([])
    await desk.pick(source(big.slice(0, AGENT_PACKAGE.bytes)))
    expect(asked).toHaveLength(1)
  })

  test('says which app it is from and what stays there, and tells no log the names', () => {
    const { origin } = FilePreview.decode({ ...faro, from: 'openclaw', out: [{ names: ['statuspage', 'tracker'], what: 'connections' }, { more: 11, names: ['a.md'], what: 'files' }] })
    expect(origin?.from).toBe('openclaw')
    expect(origin?.out.map(({ more, names, what }) => ({ more, names, what }))).toEqual([
      { more: 0, names: ['statuspage', 'tracker'], what: 'connections' },
      { more: 11, names: ['a.md'], what: 'files' },
    ])
    expect(inspect(origin, { depth: 9 }) + JSON.stringify(origin)).not.toMatch(/statuspage|a\.md/)
  })

  test('a file of agents, and a server from before, have none', () => {
    expect(FilePreview.decode(faro).origin).toBeNull()
    expect(FilePreview.decode({ ...faro, from: 'openclaw' }).origin?.out).toEqual([])
  })
})
