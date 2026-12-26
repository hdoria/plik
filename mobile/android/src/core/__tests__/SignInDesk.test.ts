import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest'
import type { JSON } from '../Models'
import { SignInDesk } from '../SignInDesk'

/** What the Store throws (Refusal): the server's no, with its code, or no answer at all. */
const no = (offline: boolean, code: string | null = null) => Object.assign(new Error('não'), { offline, code, why: 'não' })

/** A server whose answers wait until the test gives them. */
class Server {
  readonly asked: { method: string; params: Readonly<Record<string, JSON>>; ok: (v: JSON) => void; fail: (e: Error) => void }[] = []
  request(method: string, params: Record<string, JSON>): Promise<JSON | null> {
    return new Promise((ok, fail) => this.asked.push({ method, params, ok, fail }))
  }
  get methods(): string[] { return this.asked.map((a) => a.method) }
  last(method: string) {
    const found = this.asked.filter((a) => a.method === method).at(-1)
    if (!found) throw new Error(`never asked: ${method}`)
    return found
  }
  count(method: string): number { return this.asked.filter((a) => a.method === method).length }
}

const settled = () => vi.advanceTimersByTimeAsync(0)
const page = 'https://claude.ai/oauth/authorize?x=1'
const waiting = (attempt = 't1', more: Record<string, JSON> = {}) => ({ attempt, state: 'waiting', url: page, ...more })

beforeEach(() => { vi.useFakeTimers() })
afterEach(() => { vi.useRealTimers() })

async function started(signIn: JSON = { attempt: 't1', state: 'preparing' }) {
  const server = new Server()
  const desk = new SignInDesk(server)
  void desk.connect('anthropic', 'Claude de Ana')
  await settled()
  server.last('connectAiAccount').ok({ id: 's1', signIn })
  await settled()
  return { server, desk }
}
async function poll(server: Server, answer: JSON) {
  await vi.advanceTimersByTimeAsync(1500)
  server.last('aiAccountSignIn').ok(answer)
  await settled()
}

describe('signing in to a subscription', () => {
  test('two taps make one account, under the name shown', async () => {
    const server = new Server()
    const desk = new SignInDesk(server)
    void desk.connect('anthropic', 'Claude de Ana')
    void desk.connect('openai', 'ChatGPT de Ana')
    await settled()
    expect(server.asked.map((a) => [a.method, a.params])).toEqual([['connectAiAccount', { provider: 'anthropic', name: 'Claude de Ana' }]])
    expect([desk.step.kind, desk.name]).toEqual(['preparing', 'Claude de Ana'])
  })

  test('a name someone has gives way to the next, and any other no is said', async () => {
    const server = new Server()
    const desk = new SignInDesk(server)
    void desk.connect('anthropic', 'Claude de Ana')
    await settled()
    server.last('connectAiAccount').fail(no(false, 'name-taken'))
    await settled()
    expect(server.last('connectAiAccount').params).toEqual({ provider: 'anthropic', name: 'Claude de Ana 2' })
    server.last('connectAiAccount').fail(no(false))
    await settled()
    expect(desk.step).toEqual({ kind: 'refused', why: 'não' })
    expect(server.asked).toHaveLength(2)
    void desk.retry()
    await settled()
    expect(server.last('connectAiAccount').params.name).toBe('Claude de Ana')
  })

  test('an answer to the start that it cannot read is said in the app\'s words', async () => {
    const { desk } = await started({ state: 'novo' })
    expect(desk.step).toEqual({ kind: 'refused', why: 'Resposta inesperada do servidor.' })
  })

  test('leaving one whose start it cannot read still cancels it: the server takes no other meanwhile', async () => {
    const { server, desk } = await started({ attempt: 't1', state: 'novo' })
    expect(desk.step.kind).toBe('refused')
    void desk.leave()
    await settled()
    expect(server.last('cancelAiAccount').params).toEqual({ id: 's1', attempt: 't1' })
  })

  test('it follows the server from preparing to the page, and past a reading that fails', async () => {
    const { server, desk } = await started()
    await vi.advanceTimersByTimeAsync(1500)
    expect(server.last('aiAccountSignIn').params).toEqual({ id: 's1', attempt: 't1' })
    server.last('aiAccountSignIn').fail(no(true))
    await settled()
    expect(desk.step.kind).toBe('preparing')
    await poll(server, waiting())
    expect(desk.step).toEqual({ kind: 'waiting', url: page, userCode: null })
  })

  test('an answer it cannot read changes nothing', async () => {
    const { server, desk } = await started(waiting())
    for (const bad of [{ attempt: 't1', state: 'novo' }, { state: 'done' }, 'x'] as JSON[]) await poll(server, bad)
    expect(desk.step.kind).toBe('waiting')
  })

  test('with a code shown here, the page says when it is done', async () => {
    const { server, desk } = await started(waiting('t1', { userCode: 'ABCD-1234' }))
    expect(desk.step).toEqual({ kind: 'waiting', url: page, userCode: 'ABCD-1234' })
    await poll(server, { attempt: 't1', state: 'done' })
    expect(desk.step).toEqual({ kind: 'connected', plan: null })
    await vi.advanceTimersByTimeAsync(10_000)
    expect(server.count('aiAccountSignIn')).toBe(1)
    await desk.leave()
    expect(server.methods).not.toContain('cancelAiAccount')
  })

  test('the code from the page goes up once, and is kept nowhere', async () => {
    const { server, desk } = await started(waiting())
    const code = 'codigo-de-mentira'
    void desk.finish(`  ${code} `)
    void desk.finish(code)
    await settled()
    expect(server.count('finishAiAccount')).toBe(1)
    expect(server.last('finishAiAccount').params).toEqual({ id: 's1', attempt: 't1', code })
    expect(desk.finishing).toBe(true)
    const { line: _line, ...kept } = desk as unknown as { line: unknown }
    expect(JSON.stringify(kept)).not.toContain(code)
    server.last('finishAiAccount').ok({ plan: 'max' })
    await settled()
    expect(desk.step).toEqual({ kind: 'connected', plan: 'max' })
  })

  test('nothing goes without a code, nor where the page asks for the one shown here', async () => {
    const { server, desk } = await started(waiting())
    await desk.finish('  ')
    expect(server.methods).not.toContain('finishAiAccount')
    const device = await started(waiting('t1', { userCode: 'ABCD' }))
    await device.desk.finish('x')
    expect(device.server.methods).not.toContain('finishAiAccount')
  })

  test('a code refused ends the attempt, and starting again keeps the account', async () => {
    const { server, desk } = await started(waiting())
    void desk.finish('errado')
    await settled()
    server.last('finishAiAccount').fail(no(false))
    await settled()
    expect(desk.step).toEqual({ kind: 'failed', reason: 'refused', said: 'não' })
    expect(desk.finishing).toBe(false)
    void desk.retry()
    await settled()
    expect(server.last('signInAiAccount').params).toEqual({ id: 's1' })
    server.last('signInAiAccount').ok(waiting('t2'))
    await settled()
    expect(desk.step.kind).toBe('waiting')
  })

  test('the poll does not end what the code is still deciding', async () => {
    const { server, desk } = await started(waiting())
    void desk.finish('codigo')
    await settled()
    await vi.advanceTimersByTimeAsync(3000)
    expect(server.count('aiAccountSignIn')).toBe(0)
    server.last('finishAiAccount').ok({})
    await settled()
    expect(desk.step.kind).toBe('connected')
  })

  test.each([['whose answer never came', no(true)], ['the server failed on', no(false, 'failed')]])('a code %s leaves it in doubt, never refused', async (_, why) => {
    const { server, desk } = await started(waiting())
    void desk.finish('codigo')
    await settled()
    server.last('finishAiAccount').fail(why)
    await settled()
    expect([desk.step.kind, desk.finishing, desk.unanswered]).toEqual(['waiting', true, true])
    await poll(server, waiting())
    expect(desk.finishing).toBe(true)
    await poll(server, null)
    expect(desk.step).toEqual({ kind: 'inDoubt' })
  })

  describe('a code with no answer, on a server that says whether it got there', () => {
    const lost = async (why = no(true)) => {
      const at = await started(waiting('t1', { checking: false }))
      void at.desk.finish('codigo')
      await settled()
      at.server.last('finishAiAccount').fail(why)
      await settled()
      return at
    }
    const said = (desk: SignInDesk) => [desk.step.kind, desk.finishing, desk.unanswered, desk.notArrived]

    test('is asked for again when it did not, and goes up a second time', async () => {
      const { server, desk } = await lost()
      expect(said(desk)).toEqual(['waiting', true, true, false])
      await poll(server, waiting('t1', { checking: false }))
      expect(said(desk)).toEqual(['waiting', false, false, true])
      // It stays said while the person pastes it again.
      await poll(server, waiting('t1', { checking: false }))
      expect(said(desk)).toEqual(['waiting', false, false, true])
      void desk.finish('codigo')
      await settled()
      expect(said(desk)).toEqual(['waiting', true, false, false])
      expect(server.count('finishAiAccount')).toBe(2)
      server.last('finishAiAccount').ok({ plan: 'max' })
      await settled()
      expect(desk.step).toEqual({ kind: 'connected', plan: 'max' })
    })

    test('is waited for while it is checked, and no other goes up', async () => {
      const { server, desk } = await lost(no(false, 'failed'))
      await poll(server, waiting('t1', { checking: true }))
      void desk.finish('outro')
      await settled()
      expect([...said(desk), server.count('finishAiAccount')]).toEqual(['waiting', true, true, false, 1])
      await poll(server, { attempt: 't1', state: 'failed', reason: 'managed' })
      expect(desk.step).toEqual({ kind: 'failed', reason: 'managed', said: null })
    })

    test('that gets there after the field came back is waited for all the same', async () => {
      const { server, desk } = await lost()
      await poll(server, waiting('t1', { checking: false }))
      await poll(server, waiting('t1', { checking: true }))
      expect(said(desk)).toEqual(['waiting', true, true, false])
      await poll(server, null)
      expect(desk.step).toEqual({ kind: 'inDoubt' })
    })

    test('a second one refused does not end the first, which is being checked', async () => {
      const { server, desk } = await lost()
      await poll(server, waiting('t1', { checking: false }))
      void desk.finish('codigo')
      await settled()
      server.last('finishAiAccount').fail(no(false))
      await settled()
      expect(said(desk)).toEqual(['waiting', true, true, false])
      await poll(server, waiting('t1', { checking: true }))
      expect(said(desk)).toEqual(['waiting', true, true, false])
    })

    test.each([['ended it', { attempt: 't1', state: 'failed', reason: 'refused' }], ['was not even checked', waiting('t1', { checking: false })]])('a second one refused that %s is said in the words of the server', async (_, now) => {
      const { server, desk } = await lost()
      await poll(server, waiting('t1', { checking: false }))
      void desk.finish('errado')
      await settled()
      server.last('finishAiAccount').fail(no(false))
      await settled()
      await poll(server, now)
      expect(desk.step).toEqual({ kind: 'failed', reason: 'refused', said: 'não' })
    })

    test('a reading asked for before it went up says nothing of it', async () => {
      const { server, desk } = await started(waiting('t1', { checking: false }))
      await vi.advanceTimersByTimeAsync(1500)
      void desk.finish('codigo')
      await settled()
      server.last('finishAiAccount').fail(no(true))
      await settled()
      server.last('aiAccountSignIn').ok(waiting('t1', { checking: false }))
      await settled()
      expect(said(desk)).toEqual(['waiting', true, true, false])
    })

    test('one asked for again may still have ended a sign-in that is no longer there', async () => {
      const { server, desk } = await lost()
      await poll(server, waiting('t1', { checking: false }))
      expect(said(desk)).toEqual(['waiting', false, false, true])
      await poll(server, null)
      expect(desk.step).toEqual({ kind: 'inDoubt' })
    })

    test('starting over forgets it', async () => {
      const { server, desk } = await lost()
      await poll(server, waiting('t1', { checking: false }))
      void desk.retry()
      await settled()
      server.last('signInAiAccount').ok(waiting('t2', { checking: false }))
      await settled()
      expect(said(desk)).toEqual(['waiting', false, false, false])
      void desk.finish('errado')
      await settled()
      server.last('finishAiAccount').fail(no(false))
      await settled()
      expect(desk.step).toEqual({ kind: 'failed', reason: 'refused', said: 'não' })
    })
  })

  test('one the server no longer has is over', async () => {
    const { server, desk } = await started(waiting())
    await poll(server, null)
    expect(desk.step).toEqual({ kind: 'failed', reason: 'expired', said: null })
  })

  test('why it failed comes from the server', async () => {
    const { server, desk } = await started()
    await poll(server, { attempt: 't1', state: 'failed', reason: 'managed' })
    expect(desk.step).toEqual({ kind: 'failed', reason: 'managed', said: null })
  })
})

describe('a start whose answer never came', () => {
  const account = (more: Record<string, JSON> = {}): JSON => ({ id: 's1', provider: 'anthropic', name: 'Claude de Ana', state: 'signed-out', mine: true, owner: 'Ana', answers: 'owner', signingIn: true, agents: 0, ...more })
  const has = (...accounts: JSON[]): JSON => ({ accounts, connections: [], default: null })
  const doubts: [string, Error][] = [['the line fell', no(true)], ['the server failed', no(false, 'failed')]]
  async function doubted(why: Error = no(true)) {
    const server = new Server()
    const desk = new SignInDesk(server)
    void desk.connect('anthropic', 'Claude de Ana')
    await settled()
    server.last('connectAiAccount').fail(why)
    await settled()
    return { server, desk }
  }

  test.each(doubts)('when %s, is not said to be refused, and nothing is asked for again alone', async (_, why) => {
    const { server, desk } = await doubted(why)
    expect(desk.step).toEqual({ kind: 'maybeStarted' })
    await vi.advanceTimersByTimeAsync(10_000)
    expect(server.methods).toEqual(['connectAiAccount'])
  })

  test('starting over goes on with the account that was made', async () => {
    const { server, desk } = await doubted()
    void desk.retry()
    void desk.retry()
    await settled()
    expect(server.methods).toEqual(['connectAiAccount', 'aiSettings'])
    server.last('aiSettings').ok(has(account({ id: 'other', mine: false }), account()))
    await settled()
    expect(server.last('signInAiAccount').params).toEqual({ id: 's1' })
    server.last('signInAiAccount').ok(waiting('t2'))
    await settled()
    expect([desk.step.kind, desk.name, server.count('connectAiAccount')]).toEqual(['waiting', 'Claude de Ana', 1])
    void desk.leave()
    await settled()
    expect(server.last('cancelAiAccount').params).toEqual({ id: 's1', attempt: 't2' })
  })

  test('starting over makes one when there is none, and an account signed in to before is not it', async () => {
    const { server, desk } = await doubted()
    void desk.retry()
    await settled()
    server.last('aiSettings').ok(has(account({ signedInAt: 5 }), account({ provider: 'openai' })))
    await settled()
    expect(server.count('connectAiAccount')).toBe(2)
    expect(server.methods).not.toContain('signInAiAccount')
    server.last('connectAiAccount').ok({ id: 's2', signIn: waiting() })
    await settled()
    expect(desk.step.kind).toBe('waiting')
  })

  test('with no way to look, makes no other, and says once more that it cannot tell', async () => {
    const { server, desk } = await doubted()
    for (const _ of [1, 2]) {
      void desk.retry()
      await settled()
      server.last('aiSettings').fail(no(true))
      await settled()
      expect(desk.step).toEqual({ kind: 'maybeStarted' })
    }
    expect(server.count('connectAiAccount')).toBe(1)
    void desk.retry()
    await settled()
    server.last('aiSettings').fail(no(false))
    await settled()
    expect(desk.step).toEqual({ kind: 'refused', why: 'não' })
  })

  test('one that gets there after it was looked for is gone on with, and gets no second name', async () => {
    const { server, desk } = await doubted()
    void desk.retry()
    await settled()
    server.last('aiSettings').ok(has())
    await settled()
    server.last('connectAiAccount').fail(no(false, 'name-taken'))
    await settled()
    expect(server.count('aiSettings')).toBe(2)
    server.last('aiSettings').ok(has(account()))
    await settled()
    expect(server.last('signInAiAccount').params).toEqual({ id: 's1' })
    expect(server.count('connectAiAccount')).toBe(2)
  })

  test.each([['the name is taken and nobody can look', 'name-taken'], ['the server refuses it', undefined]])('is still looked for when %s', async (_, code) => {
    const { server, desk } = await doubted()
    void desk.retry()
    await settled()
    server.last('aiSettings').ok(has())
    await settled()
    server.last('connectAiAccount').fail(no(false, code))
    await settled()
    if (code !== undefined) server.last('aiSettings').fail(no(true))
    await settled()
    const looks = server.count('aiSettings')
    void desk.retry()
    await settled()
    expect([server.count('aiSettings'), server.count('connectAiAccount')]).toEqual([looks + 1, 2])
    server.last('aiSettings').ok(has(account()))
    await settled()
    expect(server.last('signInAiAccount').params).toEqual({ id: 's1' })
  })

  test('a second start whose answer is lost too is looked for again', async () => {
    const { server, desk } = await doubted()
    void desk.retry()
    await settled()
    server.last('aiSettings').ok(has())
    await settled()
    server.last('connectAiAccount').fail(no(true))
    await settled()
    expect(desk.step).toEqual({ kind: 'maybeStarted' })
    void desk.retry()
    await settled()
    expect([server.count('aiSettings'), server.count('connectAiAccount')]).toEqual([2, 2])
  })

  test('of an account there is, starts over on the same one', async () => {
    const server = new Server()
    const desk = new SignInDesk(server)
    void desk.again({ id: 's9', provider: 'xai', name: 'Grok de Ana' })
    await settled()
    server.last('signInAiAccount').fail(no(true))
    await settled()
    expect(desk.step).toEqual({ kind: 'maybeStarted' })
    void desk.retry()
    await settled()
    expect(server.methods).toEqual(['signInAiAccount', 'signInAiAccount'])
  })

  test('is forgotten with the sheet', async () => {
    const { server, desk } = await doubted()
    void desk.leave()
    void desk.connect('openai', 'ChatGPT de Ana')
    await settled()
    expect(server.methods).toEqual(['connectAiAccount', 'connectAiAccount'])
  })
})

describe('leaving a sign-in', () => {
  test('cancels it once, and stops asking', async () => {
    const { server, desk } = await started(waiting())
    void desk.leave()
    void desk.leave()
    await settled()
    expect(server.count('cancelAiAccount')).toBe(1)
    expect(server.last('cancelAiAccount').params).toEqual({ id: 's1', attempt: 't1' })
    await vi.advanceTimersByTimeAsync(5000)
    expect(server.methods).not.toContain('aiAccountSignIn')
  })

  test('before the account came, cancels it when it comes', async () => {
    const server = new Server()
    const desk = new SignInDesk(server)
    void desk.connect('anthropic', 'Claude de Ana')
    await settled()
    let left = false
    void desk.leave().then(() => { left = true })
    await settled()
    expect([left, server.methods]).toEqual([false, ['connectAiAccount']])
    server.last('connectAiAccount').ok({ id: 's1', signIn: waiting() })
    await settled()
    expect(server.last('cancelAiAccount').params).toEqual({ id: 's1', attempt: 't1' })
    expect(left).toBe(false)
    server.last('cancelAiAccount').ok(null)
    await settled()
    expect(left).toBe(true)
  })

  test('between two names, makes no other', async () => {
    const server = new Server()
    const desk = new SignInDesk(server)
    void desk.connect('anthropic', 'Claude de Ana')
    await settled()
    void desk.leave()
    server.last('connectAiAccount').fail(no(false, 'name-taken'))
    await settled()
    expect(server.methods).toEqual(['connectAiAccount'])
  })

  test('another account waits for the cancel of this one', async () => {
    const { server, desk } = await started(waiting())
    void desk.leave()
    void desk.connect('openai', 'ChatGPT de Ana')
    await settled()
    expect(server.count('connectAiAccount')).toBe(1)
    server.last('cancelAiAccount').fail(no(true))
    await settled()
    expect(server.last('connectAiAccount').params).toEqual({ provider: 'openai', name: 'ChatGPT de Ana' })
  })

  test('a late answer of what was left changes nothing', async () => {
    const { server, desk } = await started(waiting())
    void desk.finish('codigo')
    await settled()
    void desk.leave()
    await settled()
    server.last('finishAiAccount').ok({ plan: 'max' })
    await settled()
    expect(desk.step.kind).not.toBe('connected')
  })
})

test('signing in again starts from the account there is', async () => {
  const server = new Server()
  const desk = new SignInDesk(server)
  void desk.again({ id: 's9', provider: 'xai', name: 'Grok de Ana' })
  await settled()
  expect(server.asked.map((a) => [a.method, a.params])).toEqual([['signInAiAccount', { id: 's9' }]])
  expect([desk.provider, desk.name]).toEqual(['xai', 'Grok de Ana'])
  server.last('signInAiAccount').fail(no(false))
  await settled()
  expect(desk.step).toEqual({ kind: 'refused', why: 'não' })
  void desk.retry()
  await settled()
  expect(server.count('signInAiAccount')).toBe(2)
})
