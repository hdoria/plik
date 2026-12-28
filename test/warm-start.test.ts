import { chmodSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import type { Agent, EngineId, Run, Settings } from '../src/shared/types'
import { Db } from '../src/core/db'
import { claudeEngine } from '../src/core/engines/claude'
import { fakeEngine } from '../src/core/engines/fake'
import type { Engine, EngineEvent, Turn } from '../src/core/engines/types'
import { routerTurn } from '../src/core/router'
import { Runner } from '../src/core/runs'

const ready = { installed: true, loggedIn: true }
const isWin = process.platform === 'win32'

function agent(id: string, handle: string, extra: Partial<Agent> = {}): Agent {
  return { id, name: handle, handle, role: '', color: 'sky', instructions: '', modelId: 'sonnet', effort: 'low', limit: 1_000_000, used: 0, grants: {}, memory: 'auto', computer: false, archived: false, ...extra }
}

describe('while the person types', () => {
  let db: Db
  let settings: Settings
  let warmed: string[]
  let turns: Turn[]

  function runner(): Runner {
    const fake = fakeEngine('claude', { delayMs: 1, sessions: true, warmed })
    const claude: Engine = { ...fake, run: (t) => (turns.push(t), fake.run(t)) }
    const engines: Record<EngineId, Engine> = { claude, codex: fakeEngine('codex', { delayMs: 1 }), opencode: fakeEngine('opencode'), pi: fakeEngine('pi'), antigravity: fakeEngine('antigravity'), cursor: fakeEngine('cursor'), grok: fakeEngine('grok'), cline: fakeEngine('cline'), hermes: fakeEngine('hermes'), endpoint: fakeEngine('endpoint'), copilot: fakeEngine('copilot'), dsh: fakeEngine('dsh') }
    return new Runner({ db, engines, settings: async () => settings, emit: () => {}, workDir: mkdtempSync(join(tmpdir(), 'ws-work-')) })
  }

  beforeEach(() => {
    db = new Db(join(mkdtempSync(join(tmpdir(), 'ws-db-')), 'test.db'))
    warmed = []
    turns = []
    settings = { workspaceName: 'Edu', context: '', engines: { claude: ready, codex: ready, opencode: ready, pi: ready, antigravity: ready, cursor: ready, grok: ready, cline: ready, hermes: ready, endpoint: ready, copilot: ready, dsh: ready }, routerModel: 'haiku', memoryModel: 'haiku', memoryLearning: 'approve', defaultLimit: 1000, approvalTtlHours: 24, theme: 'system', language: 'pt' }
    db.saveAgent(agent('a1', 'lia'))
    db.saveAgent(agent('a2', 'theo'))
    db.createConversation({ id: 'd1', kind: 'dm', name: 'a1', members: ['a1'] })
    db.createConversation({ id: 'c1', kind: 'channel', name: 'engenharia', members: ['a1', 'a2'] })
    db.createConversation({ id: 'c2', kind: 'channel', name: 'dados', members: ['a1'], threads: true })
  })

  it('in a DM, starts the agent’s kept session again, once it has one', async () => {
    const r = runner()
    await r.typing('d1')
    expect(warmed).toEqual([]) // nothing kept before the first reply
    await r.send('d1', 'oi')
    await r.idle()
    await r.typing('d1')
    expect(warmed).toEqual([`rewarm ${turns[0]!.session!.id}`])
  })

  it('in a channel of several agents, starts the router', async () => {
    const r = runner()
    await r.typing('c1')
    expect(warmed).toEqual(['warm haiku'])
  })

  it('in a channel, also starts the session of whoever answered last there', async () => {
    const r = runner()
    await r.send('c1', '@theo oi')
    await r.idle()
    warmed.length = 0
    await r.typing('c1')
    expect(warmed).toEqual([`rewarm ${turns[0]!.session!.id}`, 'warm haiku'])
  })

  it('opened to be read, starts nothing: the first thing written does', async () => {
    const r = runner()
    await r.send('d1', 'oi')
    await r.send('c1', '@theo oi')
    await r.idle()
    warmed.length = 0
    await r.typing('d1', undefined, true)
    await r.typing('c1', undefined, true)
    expect(warmed).toEqual([])
    await r.typing('d1')
    expect(warmed).toEqual([`rewarm ${turns[0]!.session!.id}`])
  })

  it('opened under a card a click answers, starts the kept session but not the router', async () => {
    const r = runner()
    await r.send('d1', 'oi')
    await r.send('c1', '@theo oi')
    await r.idle()
    const session = (conversation: string): string => `rewarm ${turns[conversation === 'd1' ? 0 : 1]!.session!.id}`
    const waits: Partial<Run>[] = [
      { status: 'waiting_input' },
      { status: 'waiting_approval' },
      { status: 'done', stepsOpen: true },
      { status: 'done', result: { title: 'Consulta marcada', rows: [], actions: ['Avisar minha mãe'] } }
    ]
    for (const conversation of ['d1', 'c1']) {
      const reply = db.recentMessages(conversation, 1)[0]!
      for (const run of waits) {
        db.saveMessage({ ...reply, run: { ...reply.run!, ...run } })
        warmed.length = 0
        await r.typing(conversation, undefined, true)
        expect(warmed, JSON.stringify(run)).toEqual([session(conversation)])
      }
      // Written after it, or in one of the conversation's threads: the card no longer has the last word there.
      warmed.length = 0
      await r.typing(conversation, reply.id, true)
      db.saveMessage({ id: `after-${conversation}`, conversationId: conversation, author: { kind: 'person', id: db.ownerId() }, text: 'deixa', at: reply.at + 1 })
      await r.typing(conversation, undefined, true)
      expect(warmed).toEqual([])
    }
  })

  it('starts nothing for a new thread, when paused, or with the router’s harness signed out', async () => {
    const r = runner()
    await r.typing('c2') // answers in threads: a new message opens a new one
    r.setPaused(true)
    await r.typing('c1')
    r.setPaused(false)
    settings.engines.claude = { installed: true, loggedIn: false }
    await r.typing('c1')
    expect(warmed).toEqual([])
  })
})

describe('a Claude Code process started ahead', () => {
  let dir: string
  let bin: string

  beforeEach(() => {
    dir = mkdtempSync(join(tmpdir(), 'ws-cli-'))
    const script = join(dir, 'fake-claude.mjs')
    // It leaves its number once up: how long that takes is the machine's business.
    writeFileSync(script, `${readFileSync(join(__dirname, 'fixtures', 'fake-claude.mjs'), 'utf-8')}\nwriteFileSync(join(import.meta.dirname, \`up-\${process.pid}\`), '')\n`)
    if (isWin) {
      bin = join(dir, 'claude.cmd')
      writeFileSync(bin, '@"%~dp0\\fake-claude.mjs" %*\r\n')
    } else {
      bin = join(dir, 'claude')
      writeFileSync(bin, `#!/usr/bin/env node\n${readFileSync(script, 'utf8')}`)
      chmodSync(bin, 0o755)
    }
    mkdirSync(join(dir, 'config'))
  })

  const reply = async (events: AsyncIterable<EngineEvent>): Promise<string> => {
    let text = ''
    for await (const e of events) if (e.type === 'done') text = e.text
    else if (e.type === 'error') throw new Error(e.message)
    return text
  }
  const pidOf = (text: string): string | undefined => /pid=(\d+)/.exec(text)?.[1]
  const pids = (): string[] => readdirSync(dir).flatMap((f) => (f.startsWith('up-') ? [f.slice(3)] : []))
  // The one that comes up, of those not there before. A busy machine (the whole suite at once) takes seconds to boot node.
  const started = (before: string[]): Promise<string | undefined> =>
    vi.waitFor(() => {
      const now = pids().filter((pid) => !before.includes(pid))
      expect(now).toHaveLength(1)
      return now[0]
    }, { timeout: 20_000, interval: 20 })

  it('takes the router’s next turn, already up, and only that one', async () => {
    const engine = claudeEngine(() => bin, async () => ({ env: {} }))
    const turn = (): Turn => ({ ...routerTurn('haiku', dir), prompt: 'quem responde?', signal: new AbortController().signal })
    engine.warm!(routerTurn('haiku', dir))
    const ahead = await started([])
    expect(pidOf(await reply(engine.run(turn())))).toBe(ahead)
    expect(pids()).toStrictEqual([ahead]) // and nothing else was started for it
    const cold = pidOf(await reply(engine.run(turn()))) // the spare is used up: a new process, as before
    expect(cold).not.toBe(ahead)
    expect(new Set(pids())).toStrictEqual(new Set([ahead, cold]))
    engine.dispose!()
  }, 60_000)

  it('starts a kept session’s process again, resuming it, for its next turn', async () => {
    const engine = claudeEngine(() => bin, async () => ({ env: {} }))
    const turn = (resume: boolean): Turn => ({ model: 'haiku', effort: 'low', system: 'x', prompt: 'oi', cwd: dir, account: join(dir, 'config'), signal: new AbortController().signal, session: { id: 's1', resume, keep: true } })
    await reply(engine.run(turn(false)))
    engine.dispose!() // as if it had closed after its five minutes
    const before = pids()
    engine.rewarm!('s1')
    const ahead = await started(before)
    const next = await reply(engine.run(turn(true)))
    expect(next).toMatch(/turn=1 resume=true/)
    expect(pidOf(next)).toBe(ahead)
    engine.rewarm!('unknown') // never seen: nothing to start
    engine.dispose!()
  }, 60_000)
})
