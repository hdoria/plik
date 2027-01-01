import { inspect } from 'node:util'
import { describe, expect, test } from 'vitest'
import type { JSON } from '../Models'
import { ReadyTeam, ReadyTeamDesk } from '../ReadyTeam'

/** What the Store throws (Refusal): the server's no, or no answer at all. */
const no = (why = 'não', code: string | null = null) => Object.assign(new Error(why), { offline: false, code })
const lost = () => Object.assign(new Error('sem conexão'), { offline: true, code: null })

type Asked = {
  readonly method: string
  readonly params: Readonly<Record<string, JSON>>
  readonly ok: (v: JSON | null) => void
  readonly fail: (e: Error) => void
}

/** A server whose answers wait until the test gives them. */
class Server {
  readonly asked: Asked[] = []
  request(method: string, params: Record<string, JSON>): Promise<JSON | null> {
    return new Promise((ok, fail) => {
      this.asked.push({ method, params, ok, fail })
    })
  }
  get last(): Asked {
    const found = this.asked.at(-1)
    if (!found) throw new Error('never asked')
    return found
  }
  get methods(): string[] {
    return this.asked.map((a) => a.method)
  }
}
const settled = () => new Promise((r) => setTimeout(r, 0))
const agent = (name: string): JSON => ({
  effort: 'low',
  handle: name.toLowerCase(),
  instructions: `Responda como ${name}.`,
  look: { color: 'teal' },
  name,
  role: 'Pedidos',
  skills: []
})
const preview = (names: string[]): JSON => ({
  agents: names.map(agent),
  channels: [],
  routines: [],
  stays: [],
  left: [],
  skills: [],
  plan: 'p',
  once: true
})
const waiting = (id: string, names = ['Zoe', 'Max']): JSON => ({ id, preview: preview(names) })
const came: JSON = {
  agents: [
    { id: 'a1', name: 'Zoe' },
    { id: 'a2', name: 'Max' }
  ],
  channels: 1,
  routines: 2,
  skills: 0
}

async function opened(answer: JSON | null = waiting('one')) {
  const server = new Server()
  const desk = new ReadyTeamDesk(server)
  const reading = desk.read()
  server.last.ok(answer)
  await reading
  return { server, desk }
}

describe('the team that came with the installation', () => {
  test('is all of the file, or why it cannot come in, and none when none waits', () => {
    expect(ReadyTeam.decode(null)).toBeNull()
    const team = ReadyTeam.decode(waiting('one'))
    expect([team?.id, team?.preview?.agents.map((a) => a.name), team?.refused]).toEqual(['one', ['Zoe', 'Max'], null])
    expect(team?.preview?.agents[0]?.instructions).toBe('Responda como Zoe.')
    const refused = ReadyTeam.decode({ id: 'two', refused: 'O arquivo é de uma versão mais nova.' })
    expect([refused?.id, refused?.preview, refused?.refused]).toEqual([
      'two',
      null,
      'O arquivo é de uma versão mais nova.'
    ])
  })

  test('with no channel or routine is still whole, and a big one comes whole', () => {
    expect(ReadyTeam.decode(waiting('one'))?.preview?.team).toMatchObject({ channels: [], routines: [], stays: [] })
    const many = Array.from({ length: 40 }, (_, n) => `Agente ${String(n)}`)
    expect(ReadyTeam.decode(waiting('one', many))?.preview?.agents).toHaveLength(40)
  })

  test.each<[string, JSON]>([
    // Bringing it takes the routines and the channels too: one that doesn't say them hides something.
    [
      'says nothing of its routines and channels',
      { id: 'one', preview: { agents: [agent('Zoe')], left: [], skills: [] } }
    ],
    ['has no agent', { id: 'one', preview: preview([]) }],
    ['has no id', { preview: preview(['Zoe']) }],
    ['has an empty id', { id: '', preview: preview(['Zoe']) }],
    ['says neither what it brings nor why not', { id: 'one' }],
    ['is no object', 'one']
  ])('is not shown when the answer %s', (_, answer) => {
    expect(() => ReadyTeam.decode(answer)).toThrow()
  })

  test('keeps the words of the file out of a log', async () => {
    const { desk } = await opened()
    const told = inspect(desk, { depth: 9 }) + JSON.stringify(desk.team)
    expect(told).not.toContain('Responda como Zoe.')
    const { desk: refused } = await opened({ id: 'two', refused: 'O agente Zoe não cabe.' })
    expect(inspect(refused, { depth: 9 })).not.toContain('não cabe')
  })
})

describe('bringing it in', () => {
  test('sends the id of what is on the screen, and only after it is there', async () => {
    const server = new Server()
    const desk = new ReadyTeamDesk(server)
    await desk.bring('one')
    await desk.refuse('one')
    expect(server.methods).toEqual([])
    const reading = desk.read()
    await desk.bring('one')
    expect(server.methods).toEqual(['readyTeam'])
    server.last.ok(waiting('one'))
    await reading
    const bringing = desk.bring('one')
    expect([server.last.method, server.last.params, desk.choosing]).toEqual(['bringReadyTeam', { id: 'one' }, 'bring'])
    server.last.ok(came)
    await bringing
    expect(desk.over).toEqual({
      brought: {
        agents: [
          { id: 'a1', name: 'Zoe' },
          { id: 'a2', name: 'Max' }
        ],
        channels: 1,
        routines: 2
      }
    })
    expect(desk.choosing).toBeNull()
  })

  test('two taps, or a tap on the other choice, ask once', async () => {
    const { server, desk } = await opened()
    const bringing = desk.bring('one')
    await desk.bring('one')
    await desk.refuse('one')
    await desk.read()
    expect(server.methods).toEqual(['readyTeam', 'bringReadyTeam'])
    server.last.ok(came)
    await bringing
    await desk.bring('one')
    await desk.refuse('one')
    await desk.read()
    expect(server.methods).toEqual(['readyTeam', 'bringReadyTeam'])
  })

  test('one that cannot come in is never brought, and can be left out', async () => {
    const { server, desk } = await opened({ id: 'two', refused: 'Mais novo que este servidor.' })
    await desk.bring('two')
    expect(server.methods).toEqual(['readyTeam'])
    const refusing = desk.refuse('two')
    expect([server.last.method, server.last.params]).toEqual(['refuseReadyTeam', { id: 'two' }])
    server.last.ok(null)
    await refusing
    expect(desk.over).toEqual({ brought: null })
  })

  test('null is another device that chose first: nothing came by this phone, and it goes on', async () => {
    const { server, desk } = await opened()
    const bringing = desk.bring('one')
    server.last.ok(null)
    await bringing
    expect(desk.over).toEqual({ brought: null })
    const { desk: none } = await opened(null)
    expect([none.team, none.over]).toEqual([null, { brought: null }])
  })

  test('another file left meanwhile is shown in place of the one that was read, and waits for its own yes', async () => {
    const { server, desk } = await opened()
    const bringing = desk.bring('one')
    server.last.fail(no('Veja este antes de escolher.'))
    await settled()
    expect(server.last.method).toBe('readyTeam')
    server.last.ok(waiting('two', ['Nina']))
    await expect(bringing).rejects.toThrow('Veja este antes de escolher.')
    expect([desk.team?.id, desk.team?.preview?.agents.map((a) => a.name), desk.over, desk.choosing]).toEqual([
      'two',
      ['Nina'],
      null,
      null
    ])
    expect(server.methods).toEqual(['readyTeam', 'bringReadyTeam', 'readyTeam'])
    // A tap given to the one before, which is still drawn.
    await desk.bring('one')
    await desk.refuse('one')
    expect(server.methods).toHaveLength(3)
    void desk.bring('two')
    expect(server.last.params).toEqual({ id: 'two' })
  })

  test.each(['bring', 'refuse'] as const)(
    'the answer to %s got lost, and it did get there: it goes on without asking again',
    async (choice) => {
      const { server, desk } = await opened()
      const choosing = desk[choice]('one')
      server.last.fail(lost())
      await settled()
      server.last.ok(null)
      await choosing
      expect([desk.over, desk.unsure]).toEqual([{ brought: null }, null])
      expect(server.methods.filter((m) => m !== 'readyTeam')).toHaveLength(1)
    }
  )

  test.each(['bring', 'refuse'] as const)(
    'the answer to %s got lost, and it still waits: it says so, and the same one can be chosen',
    async (choice) => {
      const { server, desk } = await opened()
      const choosing = desk[choice]('one')
      server.last.fail(lost())
      await settled()
      server.last.ok(waiting('one'))
      await expect(choosing).rejects.toThrow('sem conexão')
      expect([desk.team?.id, desk.over, desk.unsure, desk.choosing]).toEqual(['one', null, null, null])
      void desk[choice]('one')
      expect(server.last.params).toEqual({ id: 'one' })
    }
  )

  test.each(['bring', 'refuse'] as const)(
    'with no answer to %s nor to what waits, nothing more is chosen until that is read',
    async (choice) => {
      const { server, desk } = await opened()
      const choosing = desk[choice]('one')
      server.last.fail(lost())
      await settled()
      server.last.fail(lost())
      await choosing
      expect([desk.unsure, desk.choosing, desk.over]).toEqual([choice, null, null])
      await desk.bring('one')
      await desk.refuse('one')
      expect(server.methods.filter((m) => m !== 'readyTeam')).toHaveLength(1)
      const reading = desk.read()
      server.last.ok(null)
      await reading
      expect([desk.unsure, desk.over]).toEqual([null, { brought: null }])
    }
  )

  test('an answer that cannot be read is no no: what waits is read before anything is said', async () => {
    const { server, desk } = await opened()
    const bringing = desk.bring('one')
    server.last.ok({ agents: 'two' })
    await settled()
    expect(server.last.method).toBe('readyTeam')
    server.last.ok(null)
    await bringing
    expect(desk.over).toEqual({ brought: null })
  })

  test('a no with no word of what waits is still a no', async () => {
    const { server, desk } = await opened()
    const bringing = desk.bring('one')
    server.last.fail(no('Só o proprietário escolhe.'))
    await settled()
    server.last.fail(lost())
    await expect(bringing).rejects.toThrow('Só o proprietário escolhe.')
    expect([desk.unsure, desk.choosing]).toEqual([null, null])
  })
})

describe('chosen elsewhere, or no longer theirs', () => {
  test('read again when the server says it was chosen, only the last answer counts', async () => {
    const { server, desk } = await opened()
    const before = desk.read()
    const first = server.last
    const now = desk.read()
    server.last.ok(null)
    await now
    first.ok(waiting('one'))
    await before
    expect([desk.team, desk.over, desk.reading]).toEqual([null, { brought: null }, false])
  })

  test('nothing is chosen of what is on the screen while it is read again', async () => {
    const { server, desk } = await opened()
    const reading = desk.read()
    await desk.bring('one')
    await desk.refuse('one')
    expect([server.methods, desk.choosing]).toEqual([['readyTeam', 'readyTeam'], null])
    server.last.ok(waiting('one'))
    await reading
    const bringing = desk.bring('one')
    expect(server.last.method).toBe('bringReadyTeam')
    server.last.ok(came)
    await bringing
  })

  test('a reading that failed says so, and may be asked again', async () => {
    const server = new Server()
    const desk = new ReadyTeamDesk(server)
    const reading = desk.read()
    server.last.fail(lost())
    await expect(reading).rejects.toThrow('sem conexão')
    expect([desk.team, desk.reading, desk.over]).toEqual([null, false, null])
    const again = desk.read()
    server.last.ok(waiting('one'))
    await again
    expect(desk.team?.id).toBe('one')
  })

  test.each(['bring', 'refuse'] as const)(
    'signed out while %s is on its way, the answer changes nothing',
    async (choice) => {
      for (const end of ['ok', 'no', 'lost'] as const) {
        const { server, desk } = await opened()
        const choosing = desk[choice]('one')
        desk.close()
        if (end === 'ok') server.last.ok(came)
        else server.last.fail(end === 'no' ? no() : lost())
        await choosing
        expect([desk.team, desk.over, desk.unsure, desk.choosing]).toEqual([null, null, null, null])
        await desk.read()
        expect(server.methods).toHaveLength(2)
      }
    }
  )

  test('signed out while it reads what waits after a lost answer, nothing is shown', async () => {
    const { server, desk } = await opened()
    const choosing = desk.bring('one')
    server.last.fail(lost())
    await settled()
    desk.close()
    server.last.ok(waiting('two'))
    await choosing
    expect([desk.team, desk.over, desk.unsure]).toEqual([null, null, null])
  })
})
