import { describe, expect, test } from 'vitest'
import catalog from '../../generated/ai-catalog.json'
import {
  AiHere, type AskedOfAi, type Subscription, audienceOf, automaticNames, defaultNote, defaultPicks, hasTypedKey, hintOf, keyBody, keysLeft, ofCompany, signsInAgain, statusOf, usageOf, wentThrough,
} from '../AiAccounts'
import type { JSON } from '../Models'

const claude = { id: 's1', provider: 'anthropic', name: 'Claude de Ana', state: 'ready', mine: true, owner: 'Ana', answers: 'owner', signingIn: false, signedInAt: 5, agents: 2 }
const settings = (more: Record<string, JSON> = {}): Record<string, JSON> => ({ accounts: [claude], connections: [{ provider: 'openai', source: 'settings', state: 'ready', last4: 'ab12', checkedAt: 7, agents: 1 }], default: null, ...more })
const one = (more: Record<string, JSON> = {}): Subscription => AiHere.installation({ ...settings(), accounts: [{ ...claude, ...more }] }).accounts[0]!

describe('what the server says of the AI accounts', () => {
  test('is read whole', () => {
    const here = AiHere.installation(settings({ default: { provider: 'anthropic', model: 'claude-sonnet-5-6', account: 's1' }, serverModel: 'gpt-6.2-sol' }))
    expect(here.reach).toBe('installation')
    expect(here.accounts[0]).toMatchObject({ id: 's1', provider: 'anthropic', state: 'ready', answers: 'owner', until: null, plan: null, agents: 2 })
    expect(here.keys).toEqual([{ provider: 'openai', source: 'settings', state: 'ready', last4: 'ab12', checkedAt: 7, agents: 1 }])
    expect(here.standard).toEqual({ provider: 'anthropic', model: 'claude-sonnet-5-6', account: 's1' })
    expect(here.serverModel).toBe('gpt-6.2-sol')
  })

  test('to who runs nothing is their own accounts, and no more', () => {
    const here = AiHere.own([claude])
    expect([here.reach, here.accounts.length, here.keys, here.standard, here.serverModel]).toEqual(['own', 1, [], null, null])
  })

  test('is refused without its lists: an empty one would say that nothing is connected', () => {
    for (const bad of [null, {}, { accounts: [] }, { connections: [] }, { accounts: [], connections: {} }, []] as JSON[]) expect(() => AiHere.installation(bad), JSON.stringify(bad)).toThrow()
    for (const bad of [null, {}, { accounts: [] }] as JSON[]) expect(() => AiHere.own(bad)).toThrow()
  })

  test('leaves out what a newer server has and this app cannot tell, and counts it, without losing the rest', () => {
    for (const newer of [{ state: 'novo' }, { answers: 'amigos' }, { provider: 'outro' }, { id: 3 }] as Record<string, JSON>[]) {
      const accounts: JSON[] = [{ ...claude, ...newer }, { ...claude, id: 's2' }]
      const here = AiHere.installation(settings({ accounts }))
      expect([here.accounts.map((a) => a.id), here.leftOut, here.keys.length]).toEqual([['s2'], 1, 1])
      expect([AiHere.own(accounts).accounts.length, AiHere.own(accounts).leftOut]).toEqual([1, 1])
    }
    const key = { provider: 'gemini', source: 'settings', state: 'nova', agents: 0 }
    const here = AiHere.installation(settings({ connections: [key] }))
    expect([here.keys, here.leftOut, here.accounts.length]).toEqual([[], 1, 1])
    // Connected all the same: it isn't offered as one to connect.
    expect(keysLeft(here)).not.toContain('gemini')
  })
})

describe('what is said of an account', () => {
  test('signing in comes first, then nobody, then its state', () => {
    expect(statusOf(one({ signingIn: true, state: 'signed-out' }))).toBe('signingIn')
    expect(statusOf(one({ answers: 'nobody', state: 'signed-out' }))).toBe('paused')
    expect(statusOf(one({ state: 'limited' }))).toBe('limited')
    expect(statusOf(one({ state: 'signed-out' }))).toBe('signed-out')
    expect(statusOf(one())).toBe('ready')
  })

  test('the hint says who can do something about it', () => {
    expect(hintOf(one({ answers: 'nobody' }), true)).toEqual({ kind: 'nobody' })
    expect(hintOf(one({ state: 'signed-out' }), true)).toEqual({ kind: 'signIn' })
    expect(hintOf(one({ state: 'signed-out', mine: false }), true)).toEqual({ kind: 'onlyOwner' })
    expect(hintOf(one({ state: 'signed-out' }), false)).toEqual({ kind: 'onlyAdmin' })
    expect(hintOf(one({ state: 'limited' }), true)).toEqual({ kind: 'limited', until: null })
    expect(hintOf(one({ state: 'limited', until: 9 }), true)).toEqual({ kind: 'limited', until: 9 })
    expect(hintOf(one(), true)).toBeNull()
  })

  test('only its person signs in again, and only while they run the installation', () => {
    const out = { state: 'signed-out' }
    expect(signsInAgain(one(out), true)).toBe(true)
    expect(signsInAgain(one(out), false)).toBe(false)
    expect(signsInAgain(one({ ...out, mine: false }), true)).toBe(false)
    expect(signsInAgain(one(), true)).toBe(false)
  })

  test('whom it answers is a choice only for who may make it', () => {
    expect(audienceOf(one(), true)).toBe('pick')
    expect(audienceOf(one(), false)).toBe('fixed')
    expect(audienceOf(one({ mine: false }), true)).toBe('fixed')
    // Bringing it back to its person alone is for either.
    expect(audienceOf(one({ mine: false, answers: 'everyone' }), true)).toBe('pick')
    expect(audienceOf(one({ answers: 'everyone' }), false)).toBe('pick')
    expect(audienceOf(one({ answers: 'nobody' }), true)).toBe('none')
  })

  test('the use of a window that renewed says nothing', () => {
    const usage = { fiveHour: { utilization: 0.426, resetsAt: 100 }, sevenDay: { utilization: 0.9, resetsAt: 50 } }
    expect(usageOf(one({ usage }), 60)).toEqual([{ window: 'session', percent: 43, resetsAt: 100 }])
    expect(usageOf(one({ usage }), 20).map((u) => u.window)).toEqual(['session', 'week'])
    expect(usageOf(one(), 20)).toEqual([])
  })

  test('a company account is Claude on a team or enterprise plan', () => {
    expect([ofCompany('anthropic', 'team'), ofCompany('anthropic', 'enterprise'), ofCompany('anthropic', 'max'), ofCompany('openai', 'team'), ofCompany('anthropic', null)]).toEqual([true, true, false, false, false])
  })
})

test('a new account takes the first free name, within what the server accepts', () => {
  expect(automaticNames('Claude de Ana').slice(0, 3)).toEqual(['Claude de Ana', 'Claude de Ana 2', 'Claude de Ana 3'])
  expect(automaticNames('Claude de Ana')).toHaveLength(9)
  expect(automaticNames('x'.repeat(60)).every((n) => n.length <= 40)).toBe(true)
})

describe('the keys and the default model', () => {
  const here = (more: Record<string, JSON> = {}) => AiHere.installation(settings(more))

  test('a provider already connected is not offered again, and one with no key never is', () => {
    const left = keysLeft(here())
    expect(left).toContain('gemini')
    expect(left).not.toContain('openai')
    expect(left).not.toContain('xai')
  })

  test('removing the server\'s own provider leaves the server\'s key', () => {
    expect(keyBody(here({ serverModel: 'gpt-6.2-sol' }), 'openai')).toBe('server')
    expect(keyBody(here(), 'openai')).toBe('gone')
    expect(keyBody(here({ serverModel: 'gpt-6.2-sol' }), 'anthropic')).toBe('gone')
  })

  test('the picker has what is connected, and the server\'s model only when there is one', () => {
    const picks = defaultPicks(catalog, here())
    expect(picks.every((p) => p.value !== null)).toBe(true)
    expect(picks[0]?.value?.account).toBe('s1')
    expect(picks.some((p) => p.value?.provider === 'openai' && p.value.account === undefined)).toBe(true)
    expect(defaultPicks(catalog, here({ serverModel: 'gpt-6.2-sol' }))[0]?.value).toBeNull()
    // One never signed in to answers nothing.
    expect(defaultPicks(catalog, here({ accounts: [{ ...claude, signedInAt: null }] })).some((p) => p.value?.account === 's1')).toBe(false)
  })

  test('what is wrong with the default is said', () => {
    const through = (account: Record<string, JSON>) => defaultNote(here({ accounts: [{ ...claude, ...account }], default: { provider: 'anthropic', model: 'claude-sonnet-5-6', account: 's1' } }))
    expect(defaultNote(here())).toEqual({ kind: 'missing', person: '' })
    expect(defaultNote(here({ serverModel: 'gpt-6.2-sol' }))).toBeNull()
    expect(defaultNote(here({ serverModel: 'gpt-6.2-sol', connections: [] }))).toEqual({ kind: 'keyStopped', person: '' })
    expect(defaultNote(here({ default: { provider: 'gemini', model: 'x' } }))).toEqual({ kind: 'keyStopped', person: '' })
    expect(through({ state: 'signed-out' })).toEqual({ kind: 'stopped', person: 'Ana' })
    expect(through({ state: 'signed-out', mine: false })).toEqual({ kind: 'stoppedOther', person: 'Ana' })
    expect(through({ id: 'gone' })).toEqual({ kind: 'stopped', person: '' })
    expect(through({ answers: 'nobody' })).toEqual({ kind: 'nobody', person: 'Ana' })
    expect(through({})).toEqual({ kind: 'onlyYou', person: 'Ana' })
    expect(through({ mine: false })).toEqual({ kind: 'onlyOne', person: 'Ana' })
    expect(through({ answers: 'everyone' })).toBeNull()
  })
})

describe('a change whose answer never came, by what the server has now', () => {
  const key = { provider: 'openai', source: 'settings', state: 'ready', last4: 'ab12', checkedAt: 7, agents: 1 }
  const choice = { provider: 'anthropic', model: 'm', account: 's1' }
  const here = (more: Record<string, JSON> = {}): AiHere => AiHere.installation(settings(more))
  const renamed = here({ accounts: [{ ...claude, name: 'Novo nome' }] })
  /** A key typed for openai, ending in cd34 unless it says otherwise, over the one that is there (ab12, checked at 7). */
  const typed = (more: Partial<Extract<AskedOfAi, { kind: 'connectKey' }>> = {}): AskedOfAi => ({ kind: 'connectKey', provider: 'openai', had: true, last4: 'cd34', since: 7, ...more })
  /** The same, typed where there was none. */
  const first = (): AskedOfAi => typed({ had: false, since: null })
  const withKeys = (...keys: Record<string, JSON>[]): AiHere => here({ connections: keys.map((k) => ({ ...key, ...k })) })
  const cases: [string, AskedOfAi, AiHere, boolean][] = [
    ['a name that is there, as the server keeps it', { kind: 'rename', id: 's1', name: ' Novo  nome ' }, renamed, true],
    ['a name that is still the old one', { kind: 'rename', id: 's1', name: 'Novo' }, here(), false],
    ['a name of an account that is gone', { kind: 'rename', id: 's1', name: 'Novo' }, here({ accounts: [] }), false],
    ['whom it answers now', { kind: 'audience', id: 's1', audience: 'owner' }, here(), true],
    ['whom it answers, as it was', { kind: 'audience', id: 's1', audience: 'everyone' }, here(), false],
    ['an account that is gone', { kind: 'remove', id: 's1' }, here({ accounts: [] }), true],
    ['an account that is still there', { kind: 'remove', id: 's1' }, here(), false],
    ['an account this app may just not be able to read', { kind: 'remove', id: 's1' }, here({ accounts: [{ ...claude, state: 'novo' }] }), false],
    ['a first key that is there', first(), withKeys({ last4: 'cd34' }), true],
    ['a first key that is there, with no hour said', first(), withKeys({ last4: 'cd34', checkedAt: null }), true],
    ['a first key that is not there', first(), here({ connections: [] }), false],
    ["a first key whose place someone else's took", first(), here(), false],
    ["a first key that ends as another provider's", first(), withKeys({}, { provider: 'gemini', last4: 'cd34' }), false],
    ["a first key where the server's own still is, even if it ends the same", first(), withKeys({ source: 'server', last4: 'cd34' }), false],
    ['a first key that the server says no ending of', first(), withKeys({ last4: null }), false],
    ['a first key whose place a key this app cannot read has', first(), withKeys({ last4: 'cd34', state: 'nova' }), false],
    ['a first key whose place a key the server cannot read has', first(), withKeys({ last4: 'cd34', state: 'unreadable' }), false],
    ['a key in the place of another', typed(), withKeys({ last4: 'cd34', checkedAt: 8 }), true],
    ['a key that ends as the one before it', typed({ last4: 'ab12' }), withKeys({ checkedAt: 8 }), true],
    ['a key checked by a clock that was set back', typed(), withKeys({ last4: 'cd34', checkedAt: 6 }), true],
    ['a key whose place the old one still has', typed(), here(), false],
    ['a key that ends as the one still there', typed({ last4: 'ab12' }), here(), false],
    ["a key whose place someone else's took", typed(), withKeys({ last4: 'ef56', checkedAt: 8 }), false],
    ["a key that ends as another provider's", typed(), withKeys({}, { provider: 'gemini', last4: 'cd34', checkedAt: 8 }), false],
    ['a key, when nobody knows what there was', typed({ had: null, since: null }), withKeys({ last4: 'cd34', checkedAt: 8 }), false],
    ['a key, when nobody knows that there was one', typed({ had: null }), withKeys({ last4: 'cd34', checkedAt: 8 }), false],
    ['a key, when nobody knows when the one before it was checked', typed({ since: null }), withKeys({ last4: 'cd34', checkedAt: 8 }), false],
    ['a key that the server says no ending of', typed(), withKeys({ last4: null, checkedAt: 8 }), false],
    ['a key that the server says no hour of', typed(), withKeys({ last4: 'cd34', checkedAt: null }), false],
    ['a key whose place a key this app cannot read has', typed(), withKeys({ last4: 'cd34', checkedAt: 8, state: 'nova' }), false],
    ['a replacement the server cannot read, even with matching metadata', typed(), withKeys({ last4: 'cd34', checkedAt: 8, state: 'unreadable' }), false],
    ['a key checked since', { kind: 'checkKey', provider: 'openai', since: 6 }, here(), true],
    ['a key last checked before', { kind: 'checkKey', provider: 'openai', since: 7 }, here(), false],
    ['a key checked since, and no good', { kind: 'checkKey', provider: 'openai', since: 6 }, here({ connections: [{ ...key, state: 'review' }] }), false],
    ['a key that is gone', { kind: 'removeKey', provider: 'openai' }, here({ connections: [] }), true],
    ['a key that left the server\'s own', { kind: 'removeKey', provider: 'openai' }, here({ connections: [{ ...key, source: 'server' }] }), true],
    ['a key that is still there', { kind: 'removeKey', provider: 'openai' }, here(), false],
    ['the default chosen', { kind: 'default', choice }, here({ default: choice }), true],
    ['no default, as asked', { kind: 'default', choice: null }, here(), true],
    ['another default', { kind: 'default', choice }, here({ default: { ...choice, account: 's2' } }), false],
  ]
  test.each(cases)('%s', (_, asked, has, went) => expect(wentThrough(asked, has)).toBe(went))

  test("the server's own key was typed by nobody here", () => {
    expect([hasTypedKey(here(), 'openai'), hasTypedKey(here({ connections: [{ ...key, source: 'server' }] }), 'openai'), hasTypedKey(here(), 'gemini')]).toEqual([true, false, false])
  })
})
